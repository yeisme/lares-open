import { triggerDispatcherFor } from '../events/dispatcher.js';
import { and, eq } from 'drizzle-orm';
import type { ControlPlane } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ensureRoutineTables } from '../db/migrate.js';
import { assistantBudgetUsage, assistantBudgets } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { routinesEnabled } from './service.js';
import {
  RUN_BUDGET_SCHEMA,
  type BudgetDimension,
  type BudgetUsageRow,
  type RunBudget,
  type RunBudgetInput,
  type RunBudgetRecord,
  type RunBudgetScope,
  type RunBudgetScopeKind,
  type RunBudgetStatus,
  type RunBudgetUsage,
} from './types.js';

/**
 * Run budgets (lares.run_budget.v1).
 *
 * - Runs are always knowable: counted from the control plane's runs for the scope (team scope includes stage/sub runs,
 *   which carry `team_ref`). Tokens are only what the gateway reported; a call without token data is `unknown_calls_day`,
 *   never 0, and never pauses anything by itself.
 * - Windows are UTC (`hour` = clock hour, `day` = UTC day). Usage is measured live (authoritative) and rolled into
 *   `assistant_budget_usage` on every scheduler tick; reads take max(live, rolled) so a restart that lost the bounded
 *   in-memory usage ledger can never make known usage go backwards.
 * - 100% sets `paused_at` and blocks AUTOMATION only (routine tick/fire/event, resident wakes, staged stage advance,
 *   dispatchToTeam). It never kills in-flight runs and never blocks direct user chat.
 * - `paused_at` is a sticky human-visible decision: windows rolling does not clear it, only `resume` does. If the scope is
 *   still over its limit after `resume`, the status still reads `paused` (derived) and the next automation attempt
 *   re-sets `paused_at`; nothing is started in between.
 */

export const budgetsEnabled = (): boolean => routinesEnabled();

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const DEFAULT_WARN_RATIO = 0.8;
const MAX_RUN_LIMIT = 1_000_000;
const MAX_TOKEN_LIMIT = 1_000_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();
const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
const scopeId = (owner: string, kind: string, ref: string) => `${owner}\u0000${kind}\u0000${ref}`;
const usageId = (owner: string, kind: string, ref: string, win: string, start: number) => `${scopeId(owner, kind, ref)}\u0000${win}\u0000${start}`;

/** Mirror of `deriveRunBudgetState` in `@pa/contracts` (server does not depend on that package; a test pins parity). */
export function deriveBudgetState(budget: RunBudget, usage: RunBudgetUsage): RunBudgetStatus['state'] {
  if (budget.paused_at) return 'paused';
  const ratios: number[] = [];
  if (budget.runs_per_hour) ratios.push(usage.runs_hour / budget.runs_per_hour);
  if (budget.runs_per_day) ratios.push(usage.runs_day / budget.runs_per_day);
  if (budget.tokens_per_day) ratios.push(usage.tokens_known_day / budget.tokens_per_day);
  const max = ratios.length ? Math.max(...ratios) : 0;
  if (max >= 1) return 'paused';
  return max >= budget.warn_ratio ? 'warning' : 'ok';
}

// ------------------------------------------------------------------ store (memory-first, write-through)

export class BudgetStore {
  readonly budgets = new Map<string, RunBudgetRecord>();
  readonly usage = new Map<string, BudgetUsageRow>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  lastWriteError?: unknown;

  async attach(db: AssistantDb): Promise<void> {
    await ensureRoutineTables(db);
    this.db = db;
    for (const r of await db.select().from(assistantBudgets)) {
      const rec = parseJson<RunBudgetRecord>(r.dataJson);
      this.budgets.set(scopeId(r.ownerRef, r.scopeKind, r.scopeRef), {
        ...rec, owner_ref: r.ownerRef, scope: { kind: r.scopeKind as RunBudgetScopeKind, ref: r.scopeRef }, revision: r.revision,
        ...(r.pausedAt ? { paused_at: r.pausedAt.toISOString() } : {}), warned: rec.warned ?? {},
      });
    }
    for (const r of await db.select().from(assistantBudgetUsage)) {
      this.usage.set(usageId(r.ownerRef, r.scopeKind, r.scopeRef, r.windowKind, r.windowStart.getTime()), { runs: r.runs, tokens_known: Number(r.tokensKnown), unknown_calls: r.unknownCalls });
    }
  }

  reset(): void { this.budgets.clear(); this.usage.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }

  private write(op: Promise<unknown>): void {
    this.pending.push(op.catch((err) => { this.lastWriteError = err; console.error('budget store write failed', err); }));
  }

  get(owner: string, scope: RunBudgetScope): RunBudgetRecord | undefined { return this.budgets.get(scopeId(owner, scope.kind, scope.ref)); }

  put(rec: RunBudgetRecord): void {
    this.budgets.set(scopeId(rec.owner_ref, rec.scope.kind, rec.scope.ref), rec);
    if (!this.db) return;
    const data = structuredClone(rec);
    const values = {
      ownerRef: rec.owner_ref, scopeKind: rec.scope.kind, scopeRef: rec.scope.ref, revision: rec.revision,
      pausedAt: rec.paused_at ? new Date(rec.paused_at) : null, dataJson: data, updatedAt: new Date(rec.updated_at),
    };
    this.write(this.db.insert(assistantBudgets).values(values).onConflictDoUpdate({
      target: [assistantBudgets.ownerRef, assistantBudgets.scopeKind, assistantBudgets.scopeRef],
      set: { revision: values.revision, pausedAt: values.pausedAt, dataJson: data, updatedAt: values.updatedAt },
    }));
  }

  delete(owner: string, scope: RunBudgetScope): void {
    this.budgets.delete(scopeId(owner, scope.kind, scope.ref));
    const prefix = `${scopeId(owner, scope.kind, scope.ref)}\u0000`;
    for (const k of [...this.usage.keys()]) if (k.startsWith(prefix)) this.usage.delete(k);
    if (!this.db) return;
    this.write(this.db.delete(assistantBudgetUsage).where(and(eq(assistantBudgetUsage.ownerRef, owner), eq(assistantBudgetUsage.scopeKind, scope.kind), eq(assistantBudgetUsage.scopeRef, scope.ref))));
    this.write(this.db.delete(assistantBudgets).where(and(eq(assistantBudgets.ownerRef, owner), eq(assistantBudgets.scopeKind, scope.kind), eq(assistantBudgets.scopeRef, scope.ref))));
  }

  usageRow(owner: string, scope: RunBudgetScope, window: 'hour' | 'day', start: number): BudgetUsageRow | undefined {
    return this.usage.get(usageId(owner, scope.kind, scope.ref, window, start));
  }

  putUsage(owner: string, scope: RunBudgetScope, window: 'hour' | 'day', start: number, row: BudgetUsageRow): void {
    const key = usageId(owner, scope.kind, scope.ref, window, start);
    const prev = this.usage.get(key);
    if (prev && prev.runs === row.runs && prev.tokens_known === row.tokens_known && prev.unknown_calls === row.unknown_calls) return;
    this.usage.set(key, row);
    if (!this.db) return;
    const values = { ownerRef: owner, scopeKind: scope.kind, scopeRef: scope.ref, windowKind: window, windowStart: new Date(start), runs: row.runs, tokensKnown: row.tokens_known, unknownCalls: row.unknown_calls, updatedAt: new Date() };
    this.write(this.db.insert(assistantBudgetUsage).values(values).onConflictDoUpdate({
      target: [assistantBudgetUsage.ownerRef, assistantBudgetUsage.scopeKind, assistantBudgetUsage.scopeRef, assistantBudgetUsage.windowKind, assistantBudgetUsage.windowStart],
      set: { runs: values.runs, tokensKnown: values.tokensKnown, unknownCalls: values.unknownCalls, updatedAt: values.updatedAt },
    }));
  }
}

// ------------------------------------------------------------------ service

export interface BudgetCheck {
  state: RunBudgetStatus['state'];
  /** First scope that is paused (when `state === 'paused'`). */
  scope?: RunBudgetScope;
  reason?: string;
}

export type BudgetRefs = { bot_ref?: string; team_ref?: string };

export class BudgetService {
  readonly store = new BudgetStore();
  constructor(private readonly control: ControlPlane) {}

  private get cp() { return this.control.store; }

  async attachDb(db: AssistantDb): Promise<void> { await this.store.attach(db); }
  settle(): Promise<void> { return this.store.settle(); }

  assertEnabled(): void {
    if (!budgetsEnabled()) throw new ControlPlaneApiError(503, 'routines_disabled', 'Run budgets are disabled on this control plane (LARES_ROUTINES_ENABLED=false).', false, 'enable_routines');
  }

  // ------------------------------------------------------------ projection / measurement

  private project(rec: RunBudgetRecord): RunBudget {
    return {
      schema: RUN_BUDGET_SCHEMA, scope: { ...rec.scope },
      ...(rec.runs_per_hour !== undefined ? { runs_per_hour: rec.runs_per_hour } : {}),
      ...(rec.runs_per_day !== undefined ? { runs_per_day: rec.runs_per_day } : {}),
      ...(rec.tokens_per_day !== undefined ? { tokens_per_day: rec.tokens_per_day } : {}),
      warn_ratio: rec.warn_ratio, on_exceed: 'pause', ...(rec.paused_at ? { paused_at: rec.paused_at } : {}), revision: rec.revision,
    };
  }

  private static windows(nowMs: number) {
    return { hour: Math.floor(nowMs / HOUR_MS) * HOUR_MS, day: Math.floor(nowMs / DAY_MS) * DAY_MS };
  }

  /** Live usage from runs + the gateway ledger, floored by what earlier ticks already rolled for the same windows. */
  measure(owner: string, scope: RunBudgetScope, nowMs: number): RunBudgetUsage {
    const w = BudgetService.windows(nowMs);
    const mine = (r: { bot_ref?: string; team_ref?: string }) => (scope.kind === 'bot' ? r.bot_ref === scope.ref : r.team_ref === scope.ref);
    let runsHour = 0;
    let runsDay = 0;
    for (const run of this.cp.runs.values()) {
      if (run.owner_ref !== owner || !mine(run)) continue;
      const at = Date.parse(run.created_at);
      if (!(at >= w.day && at < w.day + DAY_MS)) continue;
      runsDay++;
      if (at >= w.hour && at < w.hour + HOUR_MS) runsHour++;
    }
    let tokens = 0;
    let unknown = 0;
    for (const e of this.control.usage.listUsage(owner, iso(w.day)).entries) {
      const at = Date.parse(e.at);
      if (!(at >= w.day && at < w.day + DAY_MS)) continue;
      const run = e.run_ref ? this.cp.runs.get(e.run_ref) : undefined;
      if (!mine({ bot_ref: e.bot_ref ?? run?.bot_ref, team_ref: e.team_ref ?? run?.team_ref })) continue;
      if (e.input_tokens === undefined && e.output_tokens === undefined) unknown++; // not reported: never folded into 0
      else tokens += (e.input_tokens ?? 0) + (e.output_tokens ?? 0);
    }
    const hourRow = this.store.usageRow(owner, scope, 'hour', w.hour);
    const dayRow = this.store.usageRow(owner, scope, 'day', w.day);
    return {
      runs_hour: Math.max(runsHour, hourRow?.runs ?? 0),
      runs_day: Math.max(runsDay, dayRow?.runs ?? 0),
      tokens_known_day: Math.max(tokens, dayRow?.tokens_known ?? 0),
      unknown_calls_day: Math.max(unknown, dayRow?.unknown_calls ?? 0),
    };
  }

  /** Pure read: no warning, no pause, no write. */
  statusOf(rec: RunBudgetRecord, nowMs = Date.now()): RunBudgetStatus {
    const budget = this.project(rec);
    const usage = this.measure(rec.owner_ref, rec.scope, nowMs);
    return { budget, usage, state: deriveBudgetState(budget, usage) };
  }

  private owned(owner: string, scope: RunBudgetScope): RunBudgetRecord {
    const rec = this.store.get(owner, scope);
    if (!rec) throw new ControlPlaneApiError(404, 'not_found', 'No run budget is set for this scope.');
    return rec;
  }

  private requireScope(owner: string, kindRaw: string, ref: string): RunBudgetScope {
    if (kindRaw !== 'bot' && kindRaw !== 'team') throw invalid('Budget kind must be "bot" or "team".');
    if (kindRaw === 'bot') {
      const bot = this.cp.bots.get(ref);
      if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot not found.');
    } else this.control.getTeam(owner, ref); // 404 when missing / foreign
    return { kind: kindRaw, ref };
  }

  list(owner: string): RunBudgetRecord[] {
    return [...this.store.budgets.values()].filter((r) => r.owner_ref === owner);
  }

  // ------------------------------------------------------------ user-facing CRUD

  get(owner: string, kind: string, ref: string, nowMs = Date.now()): RunBudgetStatus {
    this.assertEnabled();
    const scope = this.requireScope(owner, kind, ref);
    return this.statusOf(this.owned(owner, scope), nowMs);
  }

  private limit(v: unknown, label: string, max: number): number | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw invalid(`${label} must be an integer in [1, ${max}] or null to clear.`);
    return v;
  }

  /** Merge semantics: an absent field keeps its value, `null` clears that dimension. At least one limit must remain. */
  put(owner: string, kind: string, ref: string, input: RunBudgetInput | Record<string, unknown>, nowMs = Date.now()): RunBudgetStatus {
    this.assertEnabled();
    this.control.assertWritable();
    const scope = this.requireScope(owner, kind, ref);
    const body = input as Record<string, unknown>;
    const prev = this.store.get(owner, scope);
    const hour = this.limit(body.runs_per_hour, 'runs_per_hour', MAX_RUN_LIMIT);
    const day = this.limit(body.runs_per_day, 'runs_per_day', MAX_RUN_LIMIT);
    const tokens = this.limit(body.tokens_per_day, 'tokens_per_day', MAX_TOKEN_LIMIT);
    let warn = prev?.warn_ratio ?? DEFAULT_WARN_RATIO;
    if (body.warn_ratio !== undefined) {
      if (typeof body.warn_ratio !== 'number' || !(body.warn_ratio > 0 && body.warn_ratio <= 1)) throw invalid('warn_ratio must be a number in (0, 1].');
      warn = body.warn_ratio;
    }
    const pick = (next: number | null | undefined, cur: number | undefined) => (next === undefined ? cur : next === null ? undefined : next);
    const merged = { runs_per_hour: pick(hour, prev?.runs_per_hour), runs_per_day: pick(day, prev?.runs_per_day), tokens_per_day: pick(tokens, prev?.tokens_per_day) };
    if (merged.runs_per_hour === undefined && merged.runs_per_day === undefined && merged.tokens_per_day === undefined) {
      throw invalid('Set at least one of runs_per_hour, runs_per_day, tokens_per_day.');
    }
    const at = iso(nowMs);
    const rec: RunBudgetRecord = {
      owner_ref: owner, scope, warn_ratio: warn, revision: (prev?.revision ?? 0) + 1, warned: prev?.warned ?? {},
      ...(prev?.paused_at ? { paused_at: prev.paused_at } : {}), created_at: prev?.created_at ?? at, updated_at: at,
      ...(merged.runs_per_hour !== undefined ? { runs_per_hour: merged.runs_per_hour } : {}),
      ...(merged.runs_per_day !== undefined ? { runs_per_day: merged.runs_per_day } : {}),
      ...(merged.tokens_per_day !== undefined ? { tokens_per_day: merged.tokens_per_day } : {}),
    };
    // Changed limits are a new situation: warnings may fire again for the current windows.
    if (prev && (prev.runs_per_hour !== rec.runs_per_hour || prev.runs_per_day !== rec.runs_per_day || prev.tokens_per_day !== rec.tokens_per_day || prev.warn_ratio !== rec.warn_ratio)) rec.warned = {};
    this.store.put(rec);
    this.emit(rec, 'budget.updated');
    return this.statusOf(rec, nowMs);
  }

  remove(owner: string, kind: string, ref: string): { scope: RunBudgetScope; deleted: boolean } {
    this.assertEnabled();
    this.control.assertWritable();
    if (kind !== 'bot' && kind !== 'team') throw invalid('Budget kind must be "bot" or "team".');
    const scope: RunBudgetScope = { kind, ref };
    const rec = this.store.get(owner, scope);
    if (!rec) return { scope, deleted: false };
    this.store.delete(owner, scope);
    this.emit(rec, 'budget.deleted');
    return { scope, deleted: true };
  }

  resume(owner: string, kind: string, ref: string, nowMs = Date.now()): RunBudgetStatus {
    this.assertEnabled();
    this.control.assertWritable();
    const scope = this.requireScope(owner, kind, ref);
    const rec = this.owned(owner, scope);
    if (!rec.paused_at) return this.statusOf(rec, nowMs);
    const next: RunBudgetRecord = { ...rec, revision: rec.revision + 1, updated_at: iso(nowMs) };
    delete next.paused_at;
    this.store.put(next);
    this.emit(next, 'budget.resumed');
    return this.statusOf(next, nowMs);
  }

  // ------------------------------------------------------------ enforcement

  /**
   * Evaluate the budgets of the given scopes for an AUTOMATION attempt. Evaluating has two idempotent side effects: the
   * once-per-window warning and setting `paused_at` at >= 100%. Direct user chat never calls this.
   */
  check(owner: string, refs: BudgetRefs, nowMs = Date.now()): BudgetCheck {
    if (!budgetsEnabled()) return { state: 'ok' };
    let state: BudgetCheck['state'] = 'ok';
    const scopes: RunBudgetScope[] = [];
    if (refs.team_ref) scopes.push({ kind: 'team', ref: refs.team_ref });
    if (refs.bot_ref) scopes.push({ kind: 'bot', ref: refs.bot_ref });
    for (const scope of scopes) {
      const rec = this.store.get(owner, scope);
      if (!rec) continue;
      const after = this.evaluate(rec, nowMs);
      if (after.state === 'paused') {
        return { state: 'paused', scope, reason: `budget_paused: ${scope.kind} ${scope.ref} reached its run budget; raise the limit or resume it` };
      }
      if (after.state === 'warning') state = 'warning';
    }
    return { state };
  }

  /** `check` that throws the 409 contract error (`budget_exceeded`, next action `raise_budget`). */
  assertAllowed(owner: string, refs: BudgetRefs, nowMs = Date.now()): void {
    const res = this.check(owner, refs, nowMs);
    if (res.state !== 'paused') return;
    throw new ControlPlaneApiError(409, 'budget_exceeded', `${res.reason ?? 'Run budget exceeded.'}`, false, 'raise_budget', undefined, { scope: res.scope });
  }

  private ratios(rec: RunBudgetRecord, usage: RunBudgetUsage): { dim: BudgetDimension; ratio: number }[] {
    const out: { dim: BudgetDimension; ratio: number }[] = [];
    if (rec.runs_per_hour) out.push({ dim: 'runs_hour', ratio: usage.runs_hour / rec.runs_per_hour });
    if (rec.runs_per_day) out.push({ dim: 'runs_day', ratio: usage.runs_day / rec.runs_per_day });
    if (rec.tokens_per_day) out.push({ dim: 'tokens_day', ratio: usage.tokens_known_day / rec.tokens_per_day });
    return out;
  }

  /** Warn once per dimension-window; pause (set `paused_at`) at >= 100%. Returns the resulting status. */
  evaluate(rec: RunBudgetRecord, nowMs: number): RunBudgetStatus {
    const status = this.statusOf(rec, nowMs);
    const w = BudgetService.windows(nowMs);
    let next: RunBudgetRecord | undefined;
    const draft = () => (next ??= { ...rec, warned: { ...rec.warned } });
    for (const { dim, ratio } of this.ratios(rec, status.usage)) {
      if (ratio < rec.warn_ratio) continue;
      const windowStart = iso(dim === 'runs_hour' ? w.hour : w.day);
      if (rec.warned[dim] === windowStart) continue;
      draft().warned[dim] = windowStart;
      if (ratio < 1) this.notify(rec, 'warning', dim, windowStart, ratio);
    }
    if (!rec.paused_at && status.state === 'paused') {
      const d = draft();
      d.paused_at = iso(nowMs);
      d.revision = rec.revision + 1;
      d.updated_at = iso(nowMs);
      this.notify(d, 'paused', 'runs_day', d.paused_at, 1);
    }
    if (!next) return status;
    this.store.put(next);
    if (next.paused_at && !rec.paused_at) this.emit(next, 'budget.paused');
    else this.emit(next, 'budget.warning');
    return this.statusOf(next, nowMs);
  }

  /** Scheduler hook: roll usage windows, warn, pause. Idempotent. */
  tick(owner: string, nowMs = Date.now()): void {
    if (!budgetsEnabled()) return;
    if (this.cp.killSwitches.writer || this.cp.killSwitches.surface) return;
    const w = BudgetService.windows(nowMs);
    for (const rec of this.list(owner)) {
      try {
        const status = this.evaluate(rec, nowMs);
        const u = status.usage;
        this.store.putUsage(owner, rec.scope, 'hour', w.hour, { runs: u.runs_hour, tokens_known: 0, unknown_calls: 0 });
        this.store.putUsage(owner, rec.scope, 'day', w.day, { runs: u.runs_day, tokens_known: u.tokens_known_day, unknown_calls: u.unknown_calls_day });
      } catch (err) {
        console.error('budget tick failed', rec.scope, err);
      }
    }
  }

  // ------------------------------------------------------------ notices / events

  private scopeName(scope: RunBudgetScope): string {
    return scope.kind === 'bot' ? this.cp.bots.get(scope.ref)?.display_name ?? scope.ref : this.cp.agentTeams.get(scope.ref)?.display_name ?? scope.ref;
  }

  private notify(rec: RunBudgetRecord, phase: 'warning' | 'paused', dim: BudgetDimension, stamp: string, ratio: number): void {
    const id = `ntf_budget_${phase}_${rec.scope.kind}_${rec.scope.ref}_${phase === 'paused' ? stamp : `${dim}_${stamp}`}`;
    if (this.cp.notifications.has(id)) return;
    const name = this.scopeName(rec.scope);
    const at = iso(Date.now());
    const paused = phase === 'paused';
    this.cp.notifications.set(id, {
      notification_id: id,
      owner_ref: rec.owner_ref,
      category: 'budget_alert',
      severity: paused ? 'critical' : 'warning',
      sensitivity: 'private',
      title: paused ? `${name} 的自动化已暂停（达到运行上限）` : `${name} 的运行预算已用到 ${Math.round(ratio * 100)}%`,
      full_summary: paused ? '已达到预算上限：例行任务、分阶段推进与团队派发已暂停；进行中的运行不受影响，直接对话也不受影响。调高上限或手动恢复后继续。' : '接近预算上限，达到上限后会暂停自动化。',
      redacted_preview: paused ? '预算已用尽，自动化已暂停' : '预算接近上限',
      ...(rec.scope.kind === 'bot' ? { bot_ref: rec.scope.ref } : {}),
      url: rec.scope.kind === 'team' ? `#/teams/${encodeURIComponent(rec.scope.ref)}` : `#/bots/bot/${encodeURIComponent(rec.scope.ref)}`,
      created_at: at,
      allowed_actions: [],
      revision: 1,
      updated_at: at,
    });
  }

  private emit(rec: RunBudgetRecord, type: string): void {
    this.cp.emit(type, `budget:${rec.scope.kind}:${rec.scope.ref}`, { owner_ref: rec.owner_ref, [rec.scope.kind === 'bot' ? 'bot_ref' : 'team_ref']: rec.scope.ref },
      { scope: rec.scope, ...(rec.paused_at ? { paused_at: rec.paused_at } : {}) }, rec.revision);
    this.cp.onMutation();
  }
}

export function budgetsFor(control: ControlPlane): BudgetService {
  return triggerDispatcherFor(control).budgets;
}

export async function attachBudgetsDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await budgetsFor(control).attachDb(db);
  control.gateway.attachBudgetDb(db);
}
