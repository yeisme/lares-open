/** Pure in-memory interaction lanes. No provider data, persistence, timers, or I/O. */

import { createFairQueue, type FairQueue, type QueueItemState } from './fair-queue.js';

export type ThreadKind = string;
export type LaneState = 'idle' | 'active' | 'blocked' | 'paused';
export type TurnState = 'queued' | 'active' | 'settled' | 'unknown' | 'cancelled';
export type SettleOutcome = 'completed' | 'failed' | 'cancelled' | 'unknown';
export type RecoveryOutcome = 'cancelled' | 'retry_after_reconcile';

export type LaneKey = {
  readonly owner_ref: string;
  readonly thread_kind: ThreadKind;
  readonly thread_ref: string;
};

export type InteractionTurn = {
  readonly turn_ref: string;
  readonly seq: number;
  readonly state: TurnState;
};

export type InteractionLaneSnapshot = {
  readonly key: LaneKey;
  readonly key_ref: string;
  readonly state: LaneState;
  /** The active reference is retained while an unknown turn blocks reconciliation. */
  readonly active_turn_ref?: string;
  readonly queue_depth: number;
  readonly turns: readonly InteractionTurn[];
};

export type LaneConfig = {
  readonly max_queue_depth?: number;
  /** snake_case is accepted because the persisted contract uses that spelling. */
  readonly maxQueueDepth?: number;
};

export type EnqueueResult =
  | { readonly accepted: true; readonly turn: InteractionTurn; readonly snapshot: InteractionLaneSnapshot }
  | { readonly accepted: false; readonly reason: 'queue_full' | 'duplicate_turn'; readonly snapshot: InteractionLaneSnapshot };

export type ClaimResult =
  | { readonly claimed: true; readonly turn: InteractionTurn; readonly snapshot: InteractionLaneSnapshot }
  | { readonly claimed: false; readonly reason: 'empty' | 'not_idle'; readonly snapshot: InteractionLaneSnapshot };

export type LaneOperationResult = {
  readonly turn: InteractionTurn;
  readonly snapshot: InteractionLaneSnapshot;
};

const DEFAULT_QUEUE_DEPTH = 32;

const TURN_STATE: Record<QueueItemState, TurnState> = {
  queued: 'queued', claimed: 'active', paused: 'queued', unknown: 'unknown',
  completed: 'settled', failed: 'settled', cancelled: 'cancelled',
};

function required(value: string, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${name} is required`);
  return value;
}

function normalizeKey(key: LaneKey): LaneKey {
  return {
    owner_ref: required(key.owner_ref, 'owner_ref'),
    thread_kind: required(key.thread_kind, 'thread_kind'),
    thread_ref: required(key.thread_ref, 'thread_ref'),
  };
}

/** Stable lane identity. Callers should use the structured key when refs may contain `:`. */
export function laneKey(key: LaneKey): string {
  const normalized = normalizeKey(key);
  // JSON encoding avoids collisions when owner/thread refs contain `:`.
  return JSON.stringify([normalized.owner_ref, normalized.thread_kind, normalized.thread_ref]);
}

export function projectQueueDepth(lane: InteractionLane | InteractionLaneSnapshot): number {
  return lane instanceof InteractionLane ? lane.queueDepth() : lane.queue_depth;
}

/** Maps the lane's control state to the Bot owner-state vocabulary. */
export function projectBotLiveOwnerState(
  lane: InteractionLane | InteractionLaneSnapshot,
): 'idle' | 'busy' {
  const state = lane instanceof InteractionLane ? lane.state : lane.state;
  return state === 'idle' ? 'idle' : 'busy';
}

// Short aliases keep projection call sites readable without importing core.ts.
export const botLiveOwnerState = projectBotLiveOwnerState;
export const queueDepth = projectQueueDepth;

export class InteractionLane {
  public readonly key: LaneKey;
  public readonly key_ref: string;
  private readonly queue: FairQueue;
  private readonly sequenceByRef = new Map<string, number>();
  private laneState: LaneState = 'idle';
  private activeRef?: string;

  public constructor(key: LaneKey, config: LaneConfig = {}) {
    this.key = normalizeKey(key);
    this.key_ref = laneKey(this.key);
    const maxDepth = config.max_queue_depth ?? config.maxQueueDepth ?? DEFAULT_QUEUE_DEPTH;
    if (!Number.isInteger(maxDepth) || maxDepth < 1) throw new RangeError('max_queue_depth must be a positive integer');
    // An active or unknown turn holds its slot without consuming the waiting depth.
    this.queue = createFairQueue({ maxItems: maxDepth + 1, maxQueuedItems: maxDepth });
  }

  public get state(): LaneState { return this.laneState; }
  public get active_turn_ref(): string | undefined { return this.activeRef; }
  public queueDepth(): number {
    return this.queue.counts().queued;
  }

  public snapshot(): InteractionLaneSnapshot {
    return {
      key: { ...this.key },
      key_ref: this.key_ref,
      state: this.laneState,
      ...(this.activeRef === undefined ? {} : { active_turn_ref: this.activeRef }),
      queue_depth: this.queueDepth(),
      turns: [...this.sequenceByRef.keys()].map((ref) => this.requireTurn(ref)),
    };
  }

  public get(turnRef: string): InteractionTurn | undefined {
    const item = this.queue.get(turnRef);
    return item && { turn_ref: turnRef, seq: this.sequenceByRef.get(turnRef)!, state: TURN_STATE[item.state] };
  }

  public enqueue(turnRef: string): EnqueueResult {
    required(turnRef, 'turn_ref');
    const result = this.queue.admit({
      id: turnRef, ownerId: this.key.owner_ref, teamId: this.key_ref,
      runtimeId: this.key_ref, priority: 100,
    });
    if (!result.admitted) {
      const { code } = result.diagnostic;
      if (code === 'duplicate_id' || code === 'queue_full') {
        return { accepted: false, reason: code === 'duplicate_id' ? 'duplicate_turn' : code, snapshot: this.snapshot() };
      }
      throw new Error(result.diagnostic.message);
    }
    this.sequenceByRef.set(turnRef, this.sequenceByRef.size + 1);
    return { accepted: true, ...this.operationResult(turnRef) };
  }

  /** Claims only the oldest queued turn, and only while the lane is idle. */
  public claim(): ClaimResult {
    if (this.laneState !== 'idle') return { claimed: false, reason: 'not_idle', snapshot: this.snapshot() };
    const result = this.queue.claim();
    if (!result.claimed) return { claimed: false, reason: 'empty', snapshot: this.snapshot() };
    this.activeRef = result.item.id;
    this.laneState = 'active';
    return { claimed: true, ...this.operationResult(result.item.id) };
  }

  /** Settling unknown is deliberately different: it leaves the lane blocked. */
  public settle(turnRef: string, outcome: SettleOutcome): LaneOperationResult {
    const turn = this.requireTurn(turnRef);
    this.requireActive(turn);
    if (outcome === 'unknown') {
      this.queue.markUnknown(turnRef);
      this.laneState = 'blocked';
    } else {
      this.queue.settle(turnRef, outcome);
      this.releaseActive();
    }
    return this.operationResult(turnRef);
  }

  /** Explicitly blocks an active turn; the active reference remains visible. */
  public block(turnRef = this.activeRef): LaneOperationResult {
    if (turnRef === undefined) throw new Error('cannot block an idle lane without an active turn');
    const turn = this.requireTurn(turnRef);
    if (turn.state !== 'unknown' || turnRef !== this.activeRef) {
      this.requireActive(turn);
      this.queue.markUnknown(turnRef);
    }
    this.laneState = 'blocked';
    return this.operationResult(turnRef);
  }

  /**
   * Explicitly reconciles an unknown turn without implicitly replaying its provider side effect.
   * A caller that needs to retry must submit a new turn/message after this operation, or use a
   * separately audited provider-specific confirmation flow.
   */
  public recover(turnRef: string, outcome: RecoveryOutcome): LaneOperationResult {
    if (this.laneState !== 'blocked' || this.activeRef === undefined) throw new Error('lane is not blocked');
    if (turnRef !== this.activeRef) throw new Error(`turn ${turnRef} is not the blocking turn`);
    const turn = this.requireTurn(turnRef);
    if (turn.state !== 'unknown') throw new Error(`turn ${turnRef} is not unknown`);
    this.queue.reconcile(turnRef, outcome === 'cancelled' ? 'cancelled' : 'failed');
    this.releaseActive();
    return this.operationResult(turnRef);
  }

  /** Explicitly unblocks an unknown turn for low-level callers; ControlPlane uses recover(). */
  public unblock(turnRef?: string): LaneOperationResult {
    if (this.laneState !== 'blocked' || this.activeRef === undefined) throw new Error('lane is not blocked');
    const ref = turnRef ?? this.activeRef;
    if (ref !== this.activeRef) throw new Error(`turn ${ref} is not the blocking turn`);
    const turn = this.requireTurn(ref);
    if (turn.state !== 'unknown') throw new Error(`turn ${ref} is not unknown`);
    this.queue.requeueAfterRecovery(ref);
    this.releaseActive();
    return this.operationResult(ref);
  }

  public pause(): InteractionLaneSnapshot {
    if (this.laneState !== 'idle' && this.laneState !== 'active') throw new Error(`cannot pause ${this.laneState} lane`);
    this.laneState = 'paused';
    return this.snapshot();
  }

  public resume(): InteractionLaneSnapshot {
    if (this.laneState !== 'paused') throw new Error(`cannot resume ${this.laneState} lane`);
    this.laneState = this.activeRef === undefined ? 'idle' : 'active';
    return this.snapshot();
  }

  /** Cancellation is the only operation that clears an unknown turn without reconciliation. */
  public cancel(turnRef: string): LaneOperationResult {
    const turn = this.requireTurn(turnRef);
    if (turn.state === 'settled' || turn.state === 'cancelled') throw new Error(`turn ${turnRef} is terminal`);
    if (turn.state !== 'queued' && this.activeRef !== turnRef) throw new Error('Turn is not active: ' + turnRef);
    this.queue.cancel(turnRef);
    if (this.activeRef === turnRef) this.releaseActive();
    return this.operationResult(turnRef);
  }

  private releaseActive(): void {
    this.activeRef = undefined;
    this.laneState = 'idle';
  }

  private operationResult(turnRef: string): LaneOperationResult {
    return { turn: this.requireTurn(turnRef), snapshot: this.snapshot() };
  }

  private requireTurn(turnRef: string): InteractionTurn {
    required(turnRef, 'turn_ref');
    const turn = this.get(turnRef);
    if (!turn) throw new Error('unknown turn ' + turnRef);
    return turn;
  }

  private requireActive(turn: InteractionTurn): void {
    if (this.activeRef !== turn.turn_ref || turn.state !== 'active') throw new Error(`turn ${turn.turn_ref} is not active`);
  }
}

export class InteractionLaneStore {
  private readonly lanes = new Map<string, InteractionLane>();
  public constructor(private readonly config: LaneConfig = {}) {}

  public get(key: LaneKey): InteractionLane {
    const ref = laneKey(key);
    let lane = this.lanes.get(ref);
    if (!lane) { lane = new InteractionLane(key, this.config); this.lanes.set(ref, lane); }
    return lane;
  }

  public snapshot(key: LaneKey): InteractionLaneSnapshot { return this.get(key).snapshot(); }
  public enqueue(key: LaneKey, turnRef: string): EnqueueResult { return this.get(key).enqueue(turnRef); }
  public claim(key: LaneKey): ClaimResult { return this.get(key).claim(); }
  public settle(key: LaneKey, turnRef: string, outcome: SettleOutcome): LaneOperationResult { return this.get(key).settle(turnRef, outcome); }
  public block(key: LaneKey, turnRef?: string): LaneOperationResult { return this.get(key).block(turnRef); }
  public unblock(key: LaneKey, turnRef?: string): LaneOperationResult { return this.get(key).unblock(turnRef); }
  public recover(key: LaneKey, turnRef: string, outcome: RecoveryOutcome): LaneOperationResult {
    return this.get(key).recover(turnRef, outcome);
  }
  public cancel(key: LaneKey, turnRef: string): LaneOperationResult { return this.get(key).cancel(turnRef); }
  public projectBotLiveOwnerState(key: LaneKey): 'idle' | 'busy' { return projectBotLiveOwnerState(this.get(key)); }
  public projectQueueDepth(key: LaneKey): number { return this.get(key).queueDepth(); }
}

export function createInteractionLane(key: LaneKey, config?: LaneConfig): InteractionLane {
  return new InteractionLane(key, config);
}

export function createInteractionLaneStore(config?: LaneConfig): InteractionLaneStore {
  return new InteractionLaneStore(config);
}
