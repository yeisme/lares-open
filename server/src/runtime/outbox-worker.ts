import {
  normalizeRetryPolicy,
  type OutboxEffect,
  type OutboxEffectStatus,
  type OutboxRetryPolicy,
  type OutboxRetryMode,
} from './outbox.js';

export type OutboxClock = () => Date;
export type OutboxRunnerResult<T = unknown> = {
  status?: Exclude<OutboxEffectStatus, 'pending' | 'executing'>;
  summary?: string;
  value?: T;
};
export type OutboxRunner<T = unknown> = (effect: OutboxEffect) => Promise<OutboxRunnerResult<T>> | OutboxRunnerResult<T>;

export type DurableOutboxWorkerRepository = {
  leaseOutbox(input: { effectId?: string; ownerRef?: string; retryMode?: OutboxRetryMode; workerRef: string; leaseToken: string; leaseMs?: number }): Promise<{ effectId: string; leaseToken: string } | undefined>;
  heartbeatOutbox?(input: { effectId?: string; ownerRef?: string; workerRef: string; leaseToken: string; leaseMs?: number }): Promise<boolean>;
  settleOutbox?(effectId: string, leaseToken: string, settlement: { status: 'completed'|'failed'|'pending'|'unknown'; resultSummary?: string; error?: string }): Promise<boolean>;
};

export type OutboxWorkerOptions = {
  concurrency?: number;
  lease_ms?: number;
  leaseMs?: number;
  clock?: OutboxClock;
  onMutation?: () => void;
  repository?: DurableOutboxWorkerRepository;
  workerRef?: string;
};

export type ClaimOptions = {
  limit?: number;
  now?: Date;
  lease_ms?: number;
};

const defaultClock = () => new Date();
const iso = (date: Date) => date.toISOString();
const time = (value?: string) => (value ? Date.parse(value) : 0);

const withDefaults = (effect: OutboxEffect): OutboxEffect => {
  const timestamp = effect.created_at || new Date(0).toISOString();
  effect.priority ??= 0;
  effect.available_at ??= timestamp;
  effect.retry_policy = normalizeRetryPolicy(effect.retry_policy);
  effect.attempt_count ??= 0;
  effect.updated_at ??= timestamp;
  return effect;
};

/** In-memory lease worker; the map is intentionally the same map persisted by OutboxService. */
export class OutboxWorker {
  private readonly concurrency: number;
  private readonly leaseMs: number;
  private readonly clock: OutboxClock;
  private readonly onMutation: () => void;
  private readonly repository?: DurableOutboxWorkerRepository;
  private readonly workerRef: string;
  private readonly active = new Map<string, Promise<void>>();
  private accepting = false;

  constructor(
    private readonly effects: Map<string, OutboxEffect>,
    private readonly runner: OutboxRunner,
    options: OutboxWorkerOptions = {},
  ) {
    this.concurrency = Math.max(1, Math.floor(options.concurrency ?? 1));
    this.leaseMs = Math.max(1, options.lease_ms ?? options.leaseMs ?? 30_000);
    this.clock = options.clock ?? defaultClock;
    this.onMutation = options.onMutation ?? (() => {});
    this.repository = options.repository;
    this.workerRef = options.workerRef ?? process.env.PA_WORKER_REF ?? `outbox-worker-${process.pid}`;
  }

  /** Atomically claims the highest-priority available effects in this in-memory store. */
  claim(owner: string, options: ClaimOptions = {}): OutboxEffect[] {
    const now = options.now ?? this.clock();
    const leaseMs = Math.max(1, options.lease_ms ?? this.leaseMs);
    const candidates = [...this.effects.values()]
      .map(withDefaults)
      .filter((effect) => {
        const leaseExpired = !effect.lease_until || time(effect.lease_until) <= now.getTime();
        const available = time(effect.available_at) <= now.getTime();
        const reclaimable = effect.status === 'pending' || (effect.status === 'executing' && leaseExpired);
        return reclaimable && available && leaseExpired && !this.active.has(effect.effect_id);
      })
      .sort((a, b) => b.priority - a.priority || time(a.created_at) - time(b.created_at) || a.effect_id.localeCompare(b.effect_id));

    const claimed: OutboxEffect[] = [];
    const limit = Math.max(0, options.limit ?? 1);
    for (const effect of candidates) {
      if (claimed.length >= limit) break;
      if (effect.retry_policy.mode === 'reconcile_only') {
        this.retire(effect.effect_id, { now, force: true, reason: 'Effect is reconcile_only; automatic execution is disabled.' });
        continue;
      }
      if (effect.status === 'executing' && effect.retry_policy.mode !== 'safe_retry') {
        this.retire(effect.effect_id, { now, reason: 'Lease expired for an uncertain effect; reconcile required.' });
        continue;
      }
      const leaseUntil = new Date(now.getTime() + leaseMs);
      effect.status = 'executing';
      effect.attempt_count += 1;
      effect.lease_owner = owner;
      effect.lease_token = crypto.randomUUID();
      effect.lease_until = iso(leaseUntil);
      effect.heartbeat_at = iso(now);
      effect.updated_at = iso(now);
      effect.last_error = undefined;
      claimed.push(effect);
    }
    if (claimed.length) this.onMutation();
    return claimed;
  }

  heartbeat(effectOrId: OutboxEffect | string, owner: string, leaseMs = this.leaseMs, at = this.clock(), leaseToken?: string): OutboxEffect | undefined {
    const effect = typeof effectOrId === 'string' ? this.effects.get(effectOrId) : effectOrId;
    if (!effect || effect.status !== 'executing' || effect.lease_owner !== owner || (leaseToken !== undefined && effect.lease_token !== leaseToken) || !effect.lease_until || time(effect.lease_until) <= at.getTime()) {
      return undefined;
    }
    effect.heartbeat_at = iso(at);
    effect.lease_until = iso(new Date(at.getTime() + Math.max(1, leaseMs)));
    effect.updated_at = iso(at);
    this.onMutation();
    return effect;
  }

  settle<T>(effectOrId: OutboxEffect | string, owner: string, result: OutboxRunnerResult<T> = {}, at = this.clock(), leaseToken?: string): OutboxEffect | undefined {
    const effect = typeof effectOrId === 'string' ? this.effects.get(effectOrId) : effectOrId;
    if (!effect || effect.status !== 'executing' || effect.lease_owner !== owner || (leaseToken !== undefined && effect.lease_token !== leaseToken) || !effect.lease_until || time(effect.lease_until) <= at.getTime()) return undefined;
    const status = result.status ?? 'completed';
    effect.status = status;
    effect.result_summary = result.summary;
    effect.last_error = status === 'failed' || status === 'unknown' ? result.summary : undefined;
    effect.lease_owner = undefined;
    effect.lease_token = undefined;
    effect.lease_until = undefined;
    effect.heartbeat_at = undefined;
    effect.updated_at = iso(at);
    this.onMutation();
    return effect;
  }

  /** Retires an interrupted/expired effect without replaying an uncertain external write. */
  retire(effectOrId: OutboxEffect | string, options: { now?: Date; reason?: string; force?: boolean } = {}): OutboxEffect | undefined {
    const effect = typeof effectOrId === 'string' ? this.effects.get(effectOrId) : effectOrId;
    if (!effect) return undefined;
    withDefaults(effect);
    const at = options.now ?? this.clock();
    if (!options.force && effect.retry_policy.mode === 'safe_retry' && effect.status === 'executing' && effect.lease_until && time(effect.lease_until) > at.getTime()) return undefined;
    effect.status = 'unknown';
    effect.last_error = options.reason ?? 'Effect retired; reconcile required and automatic replay is disabled.';
    effect.result_summary = effect.last_error;
    effect.lease_owner = undefined;
    effect.lease_token = undefined;
    effect.lease_until = undefined;
    effect.heartbeat_at = undefined;
    effect.updated_at = iso(at);
    this.onMutation();
    return effect;
  }

  /** Process available work until empty, then await every in-flight runner. */
  async drain(owner = 'outbox-worker'): Promise<void> {
    this.accepting = true;
    while (this.accepting) {
      const capacity = this.concurrency - this.active.size;
      if (capacity > 0) {
        const claimed = this.claim(owner, { limit: capacity });
        for (const effect of claimed) this.launch(owner, effect);
      }
      if (this.active.size === 0) break;
      await Promise.race(this.active.values());
    }
    await Promise.all(this.active.values());
  }

  start(owner = 'outbox-worker'): Promise<void> {
    return this.drain(owner);
  }

  stop(): void {
    this.accepting = false;
  }

  private launch(owner: string, effect: OutboxEffect): void {
    let activeLeaseToken = effect.lease_token;
    let leaseOwner = owner;
    let durableLeaseToken: string | undefined;
    const ownsClaim = () => effect.status === 'executing' && effect.lease_owner === leaseOwner && effect.lease_token === activeLeaseToken;
    const task = Promise.resolve()
      .then(async () => {
        if (!this.repository) return;
        const token = crypto.randomUUID();
        const claimed = await this.repository.leaseOutbox({ effectId: effect.effect_id, ownerRef: effect.owner_ref, retryMode: effect.retry_policy.mode, workerRef: this.workerRef, leaseToken: token, leaseMs: this.leaseMs });
        if (!claimed) throw new Error('durable outbox lease was not claimable');
        durableLeaseToken = claimed.leaseToken;
        if (!ownsClaim()) throw new Error('local outbox lease was fenced');
        activeLeaseToken = claimed.leaseToken;
        leaseOwner = this.workerRef;
        effect.lease_token = activeLeaseToken;
        effect.lease_owner = leaseOwner;
        effect.lease_until = iso(new Date(this.clock().getTime() + this.leaseMs));
        effect.heartbeat_at = iso(this.clock());
      })
      .then(async () => {
        if (this.repository?.heartbeatOutbox && activeLeaseToken) {
          const live = await this.repository.heartbeatOutbox({ effectId: effect.effect_id, ownerRef: effect.owner_ref, workerRef: this.workerRef, leaseToken: activeLeaseToken, leaseMs: this.leaseMs });
          if (!live) throw new Error('durable outbox lease expired');
        }
        if (!ownsClaim()) throw new Error('local outbox lease was fenced');
        return this.runner(effect);
      })
      .then(async (result) => {
        if (this.repository?.settleOutbox && activeLeaseToken) {
          const settled = await this.repository.settleOutbox(effect.effect_id, activeLeaseToken, { status: result.status ?? 'completed', resultSummary: result.summary });
          if (!settled) throw new Error('durable outbox settle was fenced');
        }
        this.settle(effect, leaseOwner, result, this.clock(), activeLeaseToken);
      })
      .catch(async (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (this.repository?.settleOutbox && durableLeaseToken) {
          await this.repository.settleOutbox(effect.effect_id, durableLeaseToken, {
            status: effect.retry_policy.mode === 'safe_retry' ? 'pending' : 'unknown',
            resultSummary: message,
            error: message,
          }).catch(() => false);
        }
        if (!ownsClaim()) return;
        if (effect.retry_policy.mode === 'safe_retry' && effect.attempt_count < (effect.retry_policy.max_attempts ?? Infinity)) {
          const at = this.clock();
          effect.status = 'pending';
          effect.available_at = iso(new Date(at.getTime() + (effect.retry_policy.backoff_ms ?? 0)));
          effect.last_error = message;
          effect.result_summary = message;
          effect.lease_owner = undefined;
          effect.lease_token = undefined;
          effect.lease_until = undefined;
          effect.heartbeat_at = undefined;
          effect.updated_at = iso(at);
          this.onMutation();
        } else {
          this.settle(effect, leaseOwner, { status: effect.retry_policy.mode === 'safe_retry' ? 'failed' : 'unknown', summary: message }, this.clock(), activeLeaseToken);
        }
      })
      .finally(() => this.active.delete(effect.effect_id));
    this.active.set(effect.effect_id, task);
  }
}

export { OutboxWorker as DrainableEffectWorker, OutboxWorker as OutboxEffectWorker, OutboxWorker as InMemoryOutboxWorker };
export type { OutboxRetryPolicy };
