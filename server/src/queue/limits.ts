import type { BotProfile, Run, Store } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { ACTIVE_RUN_STATUSES } from '../shared/run-queue.js';
import { stewardStore } from '../steward/store.js';

export const DEFAULT_BOT_CONCURRENCY = 1;
export const MAX_BOT_CONCURRENCY = 8;
export const DEFAULT_BOT_QUEUE_LIMIT = 8;
export const MAX_BOT_QUEUE_LIMIT = 64;
export const MAX_GLOBAL_CONCURRENCY = 64;

const UNKNOWN_STATUSES = new Set(['unknown', 'reconcile_required']);

export type QueueSettings = { global_max_concurrent_runs: number | null };

export const isQueuedRun = (run: Run) => {
  if (UNKNOWN_STATUSES.has(run.status) || run.queue_state === 'unknown') return false;
  return run.queue_state === 'queued' || (run.queue_state === undefined && run.status === 'accepted');
};
export const isActiveRun = (run: Run) => ACTIVE_RUN_STATUSES.has(run.status) && !isQueuedRun(run);

/** Mirrors ControlPlane.runBot: a team's top-level run belongs to its lead bot. */
export function runBotRef(store: Pick<Store, 'agentTeams'>, run: Run): string | undefined {
  if (run.bot_ref) return run.bot_ref;
  if (!run.team_ref || run.parent_run_ref) return undefined;
  return store.agentTeams.get(run.team_ref)?.lead_bot_ref;
}

export function botConcurrencyCap(bot: Pick<BotProfile, 'max_concurrent_runs'> | undefined): number {
  const v = bot?.max_concurrent_runs;
  return typeof v === 'number' && v >= 1 ? Math.min(Math.floor(v), MAX_BOT_CONCURRENCY) : DEFAULT_BOT_CONCURRENCY;
}

export function botQueueLimit(bot: Pick<BotProfile, 'queue_limit'> | undefined): number {
  const v = bot?.queue_limit;
  return typeof v === 'number' && v >= 1 ? Math.min(Math.floor(v), MAX_BOT_QUEUE_LIMIT) : DEFAULT_BOT_QUEUE_LIMIT;
}

export function getQueueSettings(owner: string): QueueSettings {
  return { global_max_concurrent_runs: null, ...(stewardStore.get<Partial<QueueSettings>>('queue_settings', owner) ?? {}) };
}

export function setGlobalCap(owner: string, cap: number | null): QueueSettings {
  if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > MAX_GLOBAL_CONCURRENCY)) {
    throw new ControlPlaneApiError(400, 'invalid_argument', `global_max_concurrent_runs must be null or an integer 1..${MAX_GLOBAL_CONCURRENCY}.`);
  }
  const next = { ...getQueueSettings(owner), global_max_concurrent_runs: cap };
  stewardStore.put('queue_settings', owner, owner, next);
  return next;
}

export function ownerActiveRuns(store: Pick<Store, 'runs'>, owner: string): number {
  let n = 0;
  for (const r of store.runs.values()) if (r.owner_ref === owner && isActiveRun(r)) n++;
  return n;
}

/** True when a new or queued direct Bot run must wait (bot cap, paused queue, or owner-wide cap). */
export function botMustWait(store: Pick<Store, 'runs' | 'bots' | 'agentTeams'>, owner: string, botRef: string): boolean {
  const bot = store.bots.get(botRef);
  if (bot?.queue_paused) return true;
  let active = 0;
  for (const r of store.runs.values()) {
    if (r.owner_ref === owner && runBotRef(store, r) === botRef && isActiveRun(r)) active++;
  }
  if (active >= botConcurrencyCap(bot)) return true;
  const global = getQueueSettings(owner).global_max_concurrent_runs;
  return global !== null && ownerActiveRuns(store, owner) >= global;
}
