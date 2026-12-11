import type { ControlPlane, Run } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import type { UsageEntry } from '../usage/index.js';

export const STATS_RANGES = { '7d': 7, '30d': 30 } as const;
export type StatsRange = keyof typeof STATS_RANGES;

const DAY_MS = 86_400_000;
const MAX_RUN_MS = DAY_MS;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'permission_denied']);
const FAILED = new Set(['failed', 'permission_denied']);

type Bucket = {
  input_tokens: number; output_tokens: number; cache_tokens: number; reasoning_tokens: number;
  cost_minor: number; cost_unknown_entries: number; currency: string | null;
  runs: number; completed: number; failed: number; success_rate: number | null;
  active_ms: number; queue_ms_avg: number | null; _queue_sum: number; _queue_n: number;
};
const bucket = (): Bucket => ({
  input_tokens: 0, output_tokens: 0, cache_tokens: 0, reasoning_tokens: 0, cost_minor: 0, cost_unknown_entries: 0, currency: null,
  runs: 0, completed: 0, failed: 0, success_rate: null, active_ms: 0, queue_ms_avg: null, _queue_sum: 0, _queue_n: 0,
});

function addUsage(b: Bucket, e: UsageEntry) {
  b.input_tokens += e.input_tokens ?? 0;
  b.output_tokens += e.output_tokens ?? 0;
  b.cache_tokens += (e.cache_read_tokens ?? 0) + (e.cache_write_tokens ?? 0);
  b.reasoning_tokens += e.reasoning_tokens ?? 0;
  if (e.cost_state !== 'unknown' && e.cost_minor !== undefined) {
    b.cost_minor += e.cost_minor;
    b.currency = b.currency ?? e.currency ?? null;
  } else b.cost_unknown_entries += 1;
  if (e.queue_ms !== undefined) { b._queue_sum += e.queue_ms; b._queue_n += 1; }
}

/** Run 的占用时长：终态用 updated_at-created_at，进行中用 now-created_at，单次封顶 24h（近似值，不含排队）。 */
export function runDurationMs(r: Run, nowMs: number): number {
  const start = Date.parse(r.queue_claimed_at ?? r.created_at);
  const end = TERMINAL.has(r.status) ? Date.parse(r.updated_at) : nowMs;
  const d = end - start;
  return Number.isFinite(d) && d > 0 ? Math.min(d, MAX_RUN_MS) : 0;
}

function addRun(b: Bucket, r: Run, nowMs: number) {
  b.runs += 1;
  if (r.status === 'completed') b.completed += 1;
  if (FAILED.has(r.status)) b.failed += 1;
  b.active_ms += runDurationMs(r, nowMs);
  if (r.queue_enqueued_at && r.queue_claimed_at) {
    const q = Date.parse(r.queue_claimed_at) - Date.parse(r.queue_enqueued_at);
    if (Number.isFinite(q) && q >= 0) { b._queue_sum += q; b._queue_n += 1; }
  }
}

function finish(b: Bucket): Omit<Bucket, '_queue_sum' | '_queue_n'> {
  const { _queue_sum, _queue_n, ...rest } = b;
  const done = b.completed + b.failed;
  return { ...rest, success_rate: done > 0 ? Math.round((b.completed / done) * 1000) / 1000 : null, queue_ms_avg: _queue_n > 0 ? Math.round(_queue_sum / _queue_n) : null };
}

export function parseRange(raw: string | null | undefined): StatsRange {
  const v = raw ?? '7d';
  if (!(v in STATS_RANGES)) throw new ControlPlaneApiError(400, 'invalid_argument', 'range must be 7d or 30d.');
  return v as StatsRange;
}

export function computeRollup(control: ControlPlane, owner: string, range: StatsRange, nowMs = Date.now()) {
  const sinceMs = nowMs - STATS_RANGES[range] * DAY_MS;
  const since = new Date(sinceMs).toISOString();
  const entries = control.usage.listUsage(owner, since).entries;
  const runs = [...control.store.runs.values()].filter((r) => r.owner_ref === owner && Date.parse(r.created_at) >= sinceMs);
  const total = bucket();
  const perBot = new Map<string, Bucket>();
  const perRuntime = new Map<string, Bucket>();
  const perDay = new Map<string, Bucket>();
  const get = (m: Map<string, Bucket>, k: string) => m.get(k) ?? m.set(k, bucket()).get(k)!;
  const runtimeOf = (ref?: string) => control.runtimes.get(ref)?.kind ?? ref ?? 'pa_native';
  for (const e of entries) {
    addUsage(total, e);
    addUsage(get(perBot, e.bot_ref ?? 'unassigned'), e);
    addUsage(get(perRuntime, e.runtime_kind), e);
    addUsage(get(perDay, e.at.slice(0, 10)), e);
  }
  for (const r of runs) {
    addRun(total, r, nowMs);
    addRun(get(perBot, r.bot_ref ?? 'unassigned'), r, nowMs);
    addRun(get(perRuntime, runtimeOf(r.runtime_ref)), r, nowMs);
    addRun(get(perDay, r.created_at.slice(0, 10)), r, nowMs);
  }
  const name = (ref: string) => control.store.bots.get(ref)?.display_name ?? (ref === 'unassigned' ? '未指派' : ref);
  const days: string[] = [];
  for (let i = STATS_RANGES[range] - 1; i >= 0; i--) days.push(new Date(nowMs - i * DAY_MS).toISOString().slice(0, 10));
  return {
    schema: 'assistant.usage_rollup.v1',
    range,
    since,
    generated_at: new Date(nowMs).toISOString(),
    active_time_basis: 'run_timestamps_approx',
    total: finish(total),
    per_bot: [...perBot].map(([bot_ref, b]) => ({ bot_ref, display_name: name(bot_ref), ...finish(b) })).sort((a, b) => b.active_ms - a.active_ms),
    per_runtime: [...perRuntime].map(([runtime_kind, b]) => ({ runtime_kind, ...finish(b) })).sort((a, b) => b.runs - a.runs),
    daily: days.map((date) => ({ date, ...finish(perDay.get(date) ?? bucket()) })),
  };
}

/** 网关拒绝审计（gateway.denied / gateway.budget_exhausted）→ 拒绝码 */
function deniedCode(eventType: string, detail: Record<string, unknown>): string | undefined {
  if (eventType === 'gateway.budget_exhausted') return 'budget_exhausted';
  if (eventType === 'gateway.denied' && typeof detail.code === 'string') return detail.code;
  return undefined;
}

type BoardCell = {
  runs: number; completed: number; failed: number; _dur_sum: number; _dur_n: number;
  input: number; output: number; unknown_entries: number;
  cost_minor: number; cost_unknown_entries: number; currency: string | null;
  denied: Record<string, number>;
};
const cell = (): BoardCell => ({ runs: 0, completed: 0, failed: 0, _dur_sum: 0, _dur_n: 0, input: 0, output: 0, unknown_entries: 0, cost_minor: 0, cost_unknown_entries: 0, currency: null, denied: {} });

/**
 * Bot × 日 用量看板（assistant.usage_board.v1）。全部数据来自本地 store/usage，不发起任何网络请求。
 * unknown 成本不计入 cost_minor，仅计数到 cost_unknown_entries；无 token 计数的条目计入 tokens.unknown_entries。
 */
export function computeUsageBoard(control: ControlPlane, owner: string, range: StatsRange, nowMs = Date.now()) {
  const sinceMs = nowMs - STATS_RANGES[range] * DAY_MS;
  const since = new Date(sinceMs).toISOString();
  const cells = new Map<string, BoardCell>();
  const get = (bot: string | undefined, at: string) => {
    const k = `${bot ?? 'unassigned'}\u0000${at.slice(0, 10)}`;
    return cells.get(k) ?? cells.set(k, cell()).get(k)!;
  };
  for (const e of control.usage.listUsage(owner, since).entries) {
    const c = get(e.bot_ref, e.at);
    if (e.input_tokens === undefined && e.output_tokens === undefined) c.unknown_entries += 1;
    c.input += e.input_tokens ?? 0;
    c.output += e.output_tokens ?? 0;
    if (e.cost_state !== 'unknown' && e.cost_minor !== undefined) {
      c.cost_minor += e.cost_minor;
      c.currency = c.currency ?? e.currency ?? null;
    } else c.cost_unknown_entries += 1;
  }
  for (const r of control.store.runs.values()) {
    if (r.owner_ref !== owner || Date.parse(r.created_at) < sinceMs) continue;
    const c = get(r.bot_ref, r.created_at);
    c.runs += 1;
    if (r.status === 'completed') c.completed += 1;
    if (FAILED.has(r.status)) c.failed += 1;
    if (TERMINAL.has(r.status)) { c._dur_sum += runDurationMs(r, nowMs); c._dur_n += 1; }
  }
  for (const ev of control.store.events) {
    if (ev.correlation.owner_ref !== owner || Date.parse(ev.occurred_at) < sinceMs) continue;
    const detail = ((ev.data as { detail?: unknown }).detail ?? {}) as Record<string, unknown>;
    const code = deniedCode(ev.event_type, detail);
    if (!code) continue;
    const runBot = typeof detail.run_ref === 'string' ? control.store.runs.get(detail.run_ref)?.bot_ref : undefined;
    const c = get(typeof detail.bot_ref === 'string' ? detail.bot_ref : runBot, ev.occurred_at);
    c.denied[code] = (c.denied[code] ?? 0) + 1;
  }
  const rows = [...cells].map(([k, c]) => {
    const [bot_ref, day] = k.split('\u0000') as [string, string];
    const done = c.completed + c.failed;
    return {
      bot_ref, day,
      runs: c.runs, completed: c.completed, failed: c.failed,
      success_rate: done > 0 ? Math.round((c.completed / done) * 1000) / 1000 : null,
      avg_duration_ms: c._dur_n > 0 ? Math.round(c._dur_sum / c._dur_n) : null,
      tokens: { input: c.input, output: c.output, unknown_entries: c.unknown_entries },
      cost_minor: c.cost_minor,
      cost_unknown_entries: c.cost_unknown_entries,
      denied: c.denied,
    };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.bot_ref.localeCompare(b.bot_ref));
  const currencies = new Set([...cells.values()].map((c) => c.currency).filter((x): x is string => Boolean(x)));
  return {
    schema: 'assistant.usage_board.v1' as const,
    range,
    since,
    generated_at: new Date(nowMs).toISOString(),
    currency: currencies.size === 1 ? [...currencies][0]! : currencies.size === 0 ? null : 'mixed',
    rows,
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // 防 CSV 公式注入 + 引号转义
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function usageBoardCsv(board: ReturnType<typeof computeUsageBoard>): string {
  const codes = [...new Set(board.rows.flatMap((r) => Object.keys(r.denied)))].sort();
  const header = ['bot_ref', 'day', 'runs', 'completed', 'failed', 'success_rate', 'avg_duration_ms', 'tokens_input', 'tokens_output', 'tokens_unknown_entries', 'cost_minor', 'cost_unknown_entries', ...codes.map((c) => `denied_${c}`)];
  const lines = board.rows.map((r) => [r.bot_ref, r.day, r.runs, r.completed, r.failed, r.success_rate, r.avg_duration_ms, r.tokens.input, r.tokens.output, r.tokens.unknown_entries, r.cost_minor, r.cost_unknown_entries, ...codes.map((c) => r.denied[c] ?? 0)].map(csvCell).join(','));
  return [header.join(','), ...lines].join('\n') + '\n';
}
