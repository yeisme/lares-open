import type { AgentTeam, BotProfile, Run, RunStatus, Store } from '../core.js';
import type { FairQueue } from '../runtime/fair-queue.js';
import type { InteractionLane, InteractionLaneSnapshot } from '../runtime/interaction-lane.js';
import { ACTIVE_RUN_STATUSES, asyncWorkerEnabled } from '../shared/run-queue.js';
import { DEFAULT_MAX_QUEUED_RUNS } from '../teams/constants.js';
import {
  botConcurrencyCap,
  botQueueLimit,
  getQueueSettings,
  runBotRef,
} from './limits.js';

export const RESERVATION_HOLDING_STATUSES = ACTIVE_RUN_STATUSES;
export const UNKNOWN_RUN_STATUSES = new Set<RunStatus>(['unknown', 'reconcile_required']);

export type RunReservationState = 'queued' | 'active' | 'unknown' | 'terminal';

export type ReservationCounts = {
  active_runs: number;
  queued_runs: number;
  unknown_runs: number;
  budget_reserved: number;
  total_reserved: number;
};

export type AdmissionWaitReason =
  | 'team_paused'
  | 'team_capacity'
  | 'bot_paused'
  | 'bot_capacity'
  | 'global_capacity';

export type AdmissionRejectCode =
  | 'team_not_found'
  | 'team_paused'
  | 'team_capacity_exceeded'
  | 'queue_capacity_exceeded'
  | 'team_budget_exhausted';

export type AdmissionVerdict =
  | {
      decision: 'replay';
      existing_run: Run;
      idempotency_key: string;
      counts: ReservationCounts;
    }
  | {
      decision: 'admit_active' | 'admit_queued';
      reasons: AdmissionWaitReason[];
      counts: ReservationCounts;
      durable_queue_required: boolean;
    }
  | {
      decision: 'reject';
      code: AdmissionRejectCode;
      message: string;
      retryable: boolean;
      next_action?: string;
      counts: ReservationCounts;
    };

export type ClaimVerdict =
  | { claimable: true }
  | { claimable: false; reason: string };

export type AdmissionStoreView = Pick<Store, 'runs' | 'bots' | 'agentTeams' | 'idempotency'>;

/**
 * Single canonical classification for whether a Run holds a reservation.
 * Terminal runs hold nothing; unknown/reconcile_required ALWAYS retain an active
 * slot and budget reservation until explicitly reconciled or cancelled.
 */
export function classifyRunReservation(run: Pick<Run, 'status' | 'queue_state'>): RunReservationState {
  if (!RESERVATION_HOLDING_STATUSES.has(run.status)) return 'terminal';
  if (UNKNOWN_RUN_STATUSES.has(run.status) || run.queue_state === 'unknown') return 'unknown';
  if (run.queue_state === 'queued' || (run.queue_state === undefined && run.status === 'accepted')) return 'queued';
  return 'active';
}

export function holdsReservation(run: Pick<Run, 'status' | 'queue_state'>): boolean {
  return classifyRunReservation(run) !== 'terminal';
}

export function holdsActiveSlot(run: Pick<Run, 'status' | 'queue_state'>): boolean {
  const state = classifyRunReservation(run);
  return state === 'active' || state === 'unknown';
}

export function holdsQueuedSlot(run: Pick<Run, 'status' | 'queue_state'>): boolean {
  return classifyRunReservation(run) === 'queued';
}

export function isUnknownReservation(run: Pick<Run, 'status' | 'queue_state'>): boolean {
  return classifyRunReservation(run) === 'unknown';
}

export function countReservations(runs: Iterable<Pick<Run, 'status' | 'queue_state' | 'queue_budget'>>): ReservationCounts {
  let active_runs = 0;
  let queued_runs = 0;
  let unknown_runs = 0;
  let budget_reserved = 0;
  for (const run of runs) {
    const state = classifyRunReservation(run);
    if (state === 'terminal') continue;
    const budget = run.queue_budget ?? 1;
    budget_reserved += budget;
    if (state === 'queued') {
      queued_runs += 1;
    } else {
      active_runs += 1;
      if (state === 'unknown') unknown_runs += 1;
    }
  }
  return {
    active_runs,
    queued_runs,
    unknown_runs,
    budget_reserved,
    total_reserved: active_runs + queued_runs,
  };
}

export function projectTeamReservations(
  store: Pick<Store, 'runs'>,
  teamRef: string,
  owner?: string,
): ReservationCounts {
  const runs: Run[] = [];
  for (const run of store.runs.values()) {
    if (run.team_ref !== teamRef) continue;
    if (owner !== undefined && run.owner_ref !== owner) continue;
    runs.push(run);
  }
  return countReservations(runs);
}

export function projectBotReservations(
  store: Pick<Store, 'runs' | 'agentTeams'>,
  owner: string,
  botRef: string,
): ReservationCounts {
  const runs: Run[] = [];
  for (const run of store.runs.values()) {
    if (run.owner_ref !== owner) continue;
    if (runBotRef(store, run) !== botRef) continue;
    runs.push(run);
  }
  return countReservations(runs);
}

export function projectOwnerReservations(
  store: Pick<Store, 'runs'>,
  owner: string,
): ReservationCounts {
  const runs: Run[] = [];
  for (const run of store.runs.values()) {
    if (run.owner_ref !== owner) continue;
    runs.push(run);
  }
  return countReservations(runs);
}

/** Projects a FairQueue into the same canonical ReservationCounts vocabulary. */
export function projectFairQueueReservations(queue: FairQueue): ReservationCounts {
  const counts = queue.counts();
  const active_runs = counts.claimed + counts.unknown;
  const queued_runs = counts.queued + counts.paused;
  return {
    active_runs,
    queued_runs,
    unknown_runs: counts.unknown,
    budget_reserved: queue.reservations().global.reserved,
    total_reserved: counts.total,
  };
}

/** Projects an InteractionLane into the same canonical ReservationCounts vocabulary. */
export function projectInteractionLaneReservations(
  lane: InteractionLane | InteractionLaneSnapshot,
): ReservationCounts {
  const snap = 'snapshot' in lane ? lane.snapshot() : lane;
  let active_runs = 0;
  let queued_runs = 0;
  let unknown_runs = 0;
  for (const turn of snap.turns) {
    if (turn.state === 'queued') {
      queued_runs += 1;
    } else if (turn.state === 'active') {
      active_runs += 1;
    } else if (turn.state === 'unknown') {
      active_runs += 1;
      unknown_runs += 1;
    }
  }
  return {
    active_runs,
    queued_runs,
    unknown_runs,
    budget_reserved: active_runs + queued_runs,
    total_reserved: active_runs + queued_runs,
  };
}

export function evaluateRunAdmission(
  store: AdmissionStoreView,
  input: {
    owner: string;
    idempotency_key?: string;
    team_ref?: string;
    bot_ref?: string;
    async_worker?: boolean;
    durable_queue_enabled?: boolean;
    enforce_limits?: boolean;
  },
): AdmissionVerdict {
  const asyncMode = input.async_worker ?? asyncWorkerEnabled();
  const team: AgentTeam | undefined = input.team_ref ? store.agentTeams.get(input.team_ref) : undefined;
  const bot: BotProfile | undefined = input.bot_ref ? store.bots.get(input.bot_ref) : undefined;

  const teamCounts = input.team_ref ? projectTeamReservations(store, input.team_ref) : undefined;
  const botCounts = input.bot_ref ? projectBotReservations(store, input.owner, input.bot_ref) : undefined;
  const ownerCounts = projectOwnerReservations(store, input.owner);
  const primaryCounts = teamCounts ?? botCounts ?? ownerCounts;

  // 1. Idempotency replay always wins and never consumes a second slot.
  if (input.idempotency_key) {
    const existingRef = store.idempotency.get(input.idempotency_key);
    if (existingRef) {
      const existingRun = store.runs.get(existingRef);
      if (existingRun) {
        return {
          decision: 'replay',
          existing_run: existingRun,
          idempotency_key: input.idempotency_key,
          counts: primaryCounts,
        };
      }
    }
  }

  // 2. Hard policy/capacity rejections when caller asks to enforce limits.
  if (input.enforce_limits && input.team_ref) {
    if (!team || team.owner_ref !== input.owner) {
      return {
        decision: 'reject',
        code: 'team_not_found',
        message: 'Agent team not found.',
        retryable: false,
        counts: primaryCounts,
      };
    }
    if (team.state !== 'active') {
      return {
        decision: 'reject',
        code: 'team_paused',
        message: 'Agent team is not active; resume it before dispatching.',
        retryable: false,
        next_action: 'resume_team',
        counts: primaryCounts,
      };
    }
    if (!asyncMode && teamCounts!.active_runs >= team.policy.max_concurrent_runs) {
      return {
        decision: 'reject',
        code: 'team_capacity_exceeded',
        message: 'Agent team concurrency limit reached; wait for active runs or stop one first.',
        retryable: true,
        next_action: 'wait_or_stop_run',
        counts: primaryCounts,
      };
    }
    if (asyncMode && teamCounts!.queued_runs >= (team.policy.max_queued_runs ?? DEFAULT_MAX_QUEUED_RUNS)) {
      return {
        decision: 'reject',
        code: 'queue_capacity_exceeded',
        message: 'Agent team queue capacity reached; wait for queued work to claim or stop one first.',
        retryable: true,
        next_action: 'wait_or_stop_run',
        counts: primaryCounts,
      };
    }
    if (team.usage.budget_used >= team.policy.budget_units) {
      return {
        decision: 'reject',
        code: 'team_budget_exhausted',
        message: 'Agent team budget is exhausted.',
        retryable: false,
        next_action: 'raise_budget',
        counts: primaryCounts,
      };
    }
  }

  if (input.enforce_limits && input.bot_ref && asyncMode && botCounts!.queued_runs >= botQueueLimit(bot)) {
    return {
      decision: 'reject',
      code: 'queue_capacity_exceeded',
      message: 'Bot queue capacity reached; wait for queued work to claim or stop one first.',
      retryable: true,
      next_action: 'wait_or_stop_run',
      counts: primaryCounts,
    };
  }

  // 3. Determine whether the run must wait in queue or can start immediately.
  const reasons: AdmissionWaitReason[] = [];
  if (input.team_ref) {
    if (team && team.state !== 'active') reasons.push('team_paused');
    const maxConcurrent = team?.policy.max_concurrent_runs ?? 1;
    if (teamCounts!.active_runs >= maxConcurrent) reasons.push('team_capacity');
  }
  if (input.bot_ref) {
    if (bot?.queue_paused) reasons.push('bot_paused');
    if (botCounts!.active_runs >= botConcurrencyCap(bot)) reasons.push('bot_capacity');
  }
  const globalCap = getQueueSettings(input.owner).global_max_concurrent_runs;
  if (globalCap !== null && ownerCounts.active_runs >= globalCap) {
    reasons.push('global_capacity');
  }

  const shouldQueue = asyncMode && reasons.length > 0;
  return {
    decision: shouldQueue ? 'admit_queued' : 'admit_active',
    reasons,
    counts: primaryCounts,
    durable_queue_required: shouldQueue && Boolean(input.durable_queue_enabled),
  };
}

/**
 * Single canonical verdict for whether a queued Run can be claimed by a worker.
 * Unknown/reconcile_required runs are never claimable and keep holding their active slot.
 */
export function evaluateClaimVerdict(
  store: Pick<Store, 'runs' | 'bots' | 'agentTeams'>,
  owner: string,
  run: Run,
): ClaimVerdict {
  if (run.owner_ref !== owner) return { claimable: false, reason: 'owner_mismatch' };
  const state = classifyRunReservation(run);
  if (state !== 'queued' || run.status !== 'accepted') {
    return { claimable: false, reason: `not_queued:${state}` };
  }
  if (run.team_ref) {
    const team = store.agentTeams.get(run.team_ref);
    if (!team || team.owner_ref !== owner || team.state !== 'active') {
      return { claimable: false, reason: 'team_unavailable' };
    }
    const teamCounts = projectTeamReservations(store, team.team_ref);
    if (teamCounts.active_runs >= team.policy.max_concurrent_runs) {
      return { claimable: false, reason: 'team_capacity' };
    }
  }
  if (run.bot_ref) {
    const bot = store.bots.get(run.bot_ref);
    if (bot?.queue_paused) return { claimable: false, reason: 'bot_paused' };
    const botCounts = projectBotReservations(store, owner, run.bot_ref);
    if (botCounts.active_runs >= botConcurrencyCap(bot)) {
      return { claimable: false, reason: 'bot_capacity' };
    }
  }
  const globalCap = getQueueSettings(owner).global_max_concurrent_runs;
  if (globalCap !== null && projectOwnerReservations(store, owner).active_runs >= globalCap) {
    return { claimable: false, reason: 'global_capacity' };
  }
  return { claimable: true };
}

const inFlightAdmissions = new WeakMap<Pick<Store, 'runs' | 'idempotency'>, Map<string, Promise<Run>>>();

/**
 * Coalesces concurrent admissions for the same (store, idempotencyKey) so
 * repeated or racing keys replay the original Run without consuming a second slot.
 */
export function coalesceRunAdmission(
  store: Pick<Store, 'runs' | 'idempotency'>,
  idempotencyKey: string,
  admit: () => Promise<Run>,
): Promise<Run> {
  if (idempotencyKey) {
    const existingRef = store.idempotency.get(idempotencyKey);
    if (existingRef) {
      const existingRun = store.runs.get(existingRef);
      if (existingRun) return Promise.resolve(existingRun);
    }
    let map = inFlightAdmissions.get(store);
    if (!map) {
      map = new Map();
      inFlightAdmissions.set(store, map);
    }
    const pending = map.get(idempotencyKey);
    if (pending) return pending;

    const promise = admit().finally(() => {
      if (map!.get(idempotencyKey) === promise) map!.delete(idempotencyKey);
    });
    map.set(idempotencyKey, promise);
    return promise;
  }
  return admit();
}
