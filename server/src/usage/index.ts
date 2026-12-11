import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { ControlPlaneApiError } from '../errors.js';
import type { AssistantDb } from '../db/client.js';
import { assistantRoutePolicies, assistantUsageEntries } from '../db/schema.js';
import { KNOWN_RUNTIME_KINDS, type KnownRuntimeKind } from '../agents-audit.js';

export type UsageCostState = 'actual' | 'estimated' | 'unknown';
export type UsageOutcome = 'ok' | 'error' | 'timeout' | 'unknown';
export type RoutePolicyState = 'active' | 'paused';

export interface UsageEntry {
  /** Stable governance names; ref/at are retained as compatibility aliases. */
  entry_ref: string;
  owner_ref: string;
  created_at: string;
  ref: string;
  at: string;
  run_ref?: string;
  bot_ref?: string;
  team_ref?: string;
  runtime_kind: KnownRuntimeKind;
  provider_ref?: string;
  model_ref?: string;
  route_ref?: string;
  reservation_ref?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_minor?: number;
  currency?: string;
  cost_state: UsageCostState;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  reasoning_tokens?: number;
  latency_ms?: number;
  ttft_ms?: number;
  queue_ms?: number;
  outcome?: UsageOutcome;
  stream?: boolean;
}

export interface UsageRecordInput {
  owner_ref?: string;
  entry_ref?: string;
  created_at?: string;
  reservation_ref?: string;
  ref?: string;
  at?: string;
  run_ref?: string;
  bot_ref?: string;
  team_ref?: string;
  runtime_kind: KnownRuntimeKind | string;
  provider_ref?: string;
  model_ref?: string;
  route_ref?: string;
  input_tokens?: number;
  output_tokens?: number;
  cost_minor?: number;
  currency?: string;
  cost_state?: UsageCostState;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  reasoning_tokens?: number;
  latency_ms?: number;
  ttft_ms?: number;
  queue_ms?: number;
  outcome?: UsageOutcome;
  stream?: boolean;
}

export type GovernanceBackfillResult = { usage_rows: number; reservation_rows: number; reconcile_rows: number };
export async function backfillModelGovernance(db: AssistantDb, owner?: string): Promise<GovernanceBackfillResult> {
  const usageRows = owner ? await db.execute(sql.raw("SELECT entry_ref, owner_ref, runtime_kind, data_json FROM assistant_usage_entries WHERE owner_ref = '" + owner.replaceAll("'", "''") + "'")) : await db.execute(sql.raw("SELECT entry_ref, owner_ref, runtime_kind, data_json FROM assistant_usage_entries"));
  let usageCount = 0; let reconcileCount = 0;
  for (const row of usageRows as unknown as Array<{ entry_ref: string; owner_ref: string; runtime_kind: string; data_json: unknown }>) {
    const data = (typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json) as Record<string, unknown>;
    const costState = data.cost_state === 'actual' || data.cost_state === 'estimated' ? data.cost_state : 'unknown';
    const knownCost = costState !== 'unknown' && typeof data.cost_minor === 'number' && Number.isInteger(data.cost_minor) && data.cost_minor >= 0 && typeof data.currency === 'string' && data.currency.length > 0;
    const normalized = { ...data, runtime_kind: row.runtime_kind, cost_state: knownCost ? costState : 'unknown' };
    const needs = normalized.cost_state === 'unknown' ? 1 : 0;
    await db.execute(sql.raw("INSERT INTO assistant_usage_backfill (backfill_ref, owner_ref, source_ref, source_kind, cost_state, reconcile_required, data_json) VALUES ('backfill_" + row.entry_ref + "','" + row.owner_ref + "','" + row.entry_ref + "','usage_entry','" + normalized.cost_state + "'," + needs + ",'" + JSON.stringify(normalized).replaceAll("'", "''") + "'::jsonb) ON CONFLICT (owner_ref, source_ref) DO NOTHING"));
    usageCount++; reconcileCount += needs;
  }
  const ownerFilter = owner === undefined ? sql`true` : sql`owner_ref = ${owner}`;
  // Backfill can flag historical uncertainty. Only explicit reconciliation may clear it.
  await db.execute(sql`UPDATE assistant_budget_reservations SET reconcile_required = 1
    WHERE ${ownerFilter} AND (held_unknown_minor > 0 OR state = 'unknown') AND reconcile_required = 0`);
  const [totals] = await db.execute(sql`SELECT count(*) AS total, count(*) FILTER (WHERE reconcile_required = 1) AS held
    FROM assistant_budget_reservations WHERE ${ownerFilter}`);
  const reservationCount = Number(totals!.total);
  reconcileCount += Number(totals!.held);
  return { usage_rows: usageCount, reservation_rows: reservationCount, reconcile_rows: reconcileCount };
}

export interface RouteMatch {
  bot_ref?: string;
  team_ref?: string;
  tag?: string;
  template_name?: string;
}

export interface RouteTarget {
  runtime_kind: KnownRuntimeKind;
  model_ref?: string;
}

export interface RoutePolicy {
  ref: string;
  name: string;
  priority: number;
  match: RouteMatch;
  target: RouteTarget;
  fallback?: RouteTarget;
  monthly_cap_minor?: number;
  currency?: string;
  spent_minor?: number;
  state: RoutePolicyState;
  revision: number;
  updated_at: string;
}

export interface RoutePolicyPatch {
  name?: string;
  priority?: number;
  match?: RouteMatch;
  target?: { runtime_kind: string; model_ref?: string };
  fallback?: { runtime_kind: string; model_ref?: string } | null;
  monthly_cap_minor?: number | null;
  currency?: string;
  state?: RoutePolicyState;
}

const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
const optStr = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const nonNegInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
const validRuntime = (v: unknown): KnownRuntimeKind | undefined =>
  (KNOWN_RUNTIME_KINDS as readonly string[]).includes(String(v)) ? (String(v) as KnownRuntimeKind) : undefined;

const MAX_MS = 86_400_000;

function sanitizeUsageInput(raw: UsageRecordInput): UsageEntry {
  const entry_ref = optStr(raw.entry_ref, 120) ?? optStr(raw.ref, 120) ?? `use_${createHash('sha256').update(crypto.randomUUID()).digest('hex').slice(0, 16)}`;
  const created_at = raw.created_at && !Number.isNaN(Date.parse(raw.created_at))
    ? new Date(raw.created_at).toISOString()
    : raw.at && !Number.isNaN(Date.parse(raw.at)) ? new Date(raw.at).toISOString() : new Date().toISOString();
  const ref = entry_ref;
  const at = created_at;
  const runtime_kind = validRuntime(raw.runtime_kind) ?? 'pa_native';
  const cost = nonNegInt(raw.cost_minor);
  const currency = optStr(raw.currency, 8)?.toUpperCase();
  const claimed: UsageCostState =
    raw.cost_state === 'actual' || raw.cost_state === 'estimated' || raw.cost_state === 'unknown'
      ? raw.cost_state
      : 'unknown';
  const knownCost = claimed !== 'unknown' && cost !== undefined && currency !== undefined;
  const input_tokens = nonNegInt(raw.input_tokens);
  const output_tokens = nonNegInt(raw.output_tokens);
  const cache_read_tokens = nonNegInt(raw.cache_read_tokens);
  const cache_write_tokens = nonNegInt(raw.cache_write_tokens);
  const reasoning_tokens = nonNegInt(raw.reasoning_tokens);

  const ms = (v: unknown) => {
    const n = nonNegInt(v);
    return n !== undefined && n <= MAX_MS ? n : undefined;
  };
  let latency_ms = ms(raw.latency_ms);
  let ttft_ms = ms(raw.ttft_ms);
  const queue_ms = ms(raw.queue_ms);
  if (ttft_ms !== undefined && latency_ms !== undefined && ttft_ms > latency_ms) {
    ttft_ms = undefined;
    latency_ms = undefined;
  }

  return {
    entry_ref,
    owner_ref: optStr(raw.owner_ref) ?? 'unknown',
    created_at,
    ref,
    at,
    ...(optStr(raw.run_ref) ? { run_ref: optStr(raw.run_ref) } : {}),
    ...(optStr(raw.bot_ref) ? { bot_ref: optStr(raw.bot_ref) } : {}),
    ...(optStr(raw.team_ref) ? { team_ref: optStr(raw.team_ref) } : {}),
    runtime_kind,
    ...(optStr(raw.provider_ref) ? { provider_ref: optStr(raw.provider_ref) } : {}),
    ...(optStr(raw.model_ref) ? { model_ref: optStr(raw.model_ref) } : {}),
    ...(optStr(raw.route_ref) ? { route_ref: optStr(raw.route_ref) } : {}),
    ...(optStr(raw.reservation_ref) ? { reservation_ref: optStr(raw.reservation_ref) } : {}),
    ...(input_tokens !== undefined ? { input_tokens } : {}),
    ...(output_tokens !== undefined ? { output_tokens } : {}),
    ...(knownCost ? { cost_minor: cost, currency } : {}),
    cost_state: knownCost ? claimed : 'unknown',
    ...(cache_read_tokens !== undefined ? { cache_read_tokens } : {}),
    ...(cache_write_tokens !== undefined ? { cache_write_tokens } : {}),
    ...(reasoning_tokens !== undefined ? { reasoning_tokens } : {}),
    ...(latency_ms !== undefined ? { latency_ms } : {}),
    ...(ttft_ms !== undefined ? { ttft_ms } : {}),
    ...(queue_ms !== undefined ? { queue_ms } : {}),
    ...(raw.outcome === 'ok' || raw.outcome === 'error' || raw.outcome === 'timeout' || raw.outcome === 'unknown'
      ? { outcome: raw.outcome }
      : {}),
    ...(typeof raw.stream === 'boolean' ? { stream: raw.stream } : {}),
  };
}

export interface UsageAuditHook {
  onAudit?: (input: {
    owner: string;
    event_type: string;
    aggregate_ref: string;
    summary: string;
    detail: Record<string, unknown>;
  }) => void;
  now?: () => string;
}

export class UsageRoutingService {
  private readonly usageByOwner = new Map<string, UsageEntry[]>();
  private readonly policiesByOwner = new Map<string, Map<string, RoutePolicy>>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  private readonly now: () => string;
  private readonly onAudit?: UsageAuditHook['onAudit'];

  constructor(opts: UsageAuditHook = {}) {
    this.now = opts.now ?? (() => new Date().toISOString());
    this.onAudit = opts.onAudit;
  }

  async attach(db: AssistantDb, owner?: string): Promise<void> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_usage_entries (
        entry_ref text PRIMARY KEY,
        owner_ref text NOT NULL,
        at timestamptz NOT NULL,
        runtime_kind text NOT NULL,
        data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_route_policies (
        policy_ref text PRIMARY KEY,
        owner_ref text NOT NULL,
        priority integer NOT NULL DEFAULT 100,
        state text NOT NULL DEFAULT 'active',
        revision integer NOT NULL DEFAULT 1,
        data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    this.db = db;

    const usageRows = owner
      ? await db.select().from(assistantUsageEntries).where(eq(assistantUsageEntries.ownerRef, owner))
      : await db.select().from(assistantUsageEntries);
    for (const row of usageRows) {
      const list = this.usageByOwner.get(row.ownerRef) ?? [];
      const data = (typeof row.dataJson === 'string' ? JSON.parse(row.dataJson) : row.dataJson) as UsageEntry;
      if (!list.some((e) => e.ref === row.entryRef)) {
        list.push(sanitizeUsageInput({ ...data, owner_ref: row.ownerRef, ref: row.entryRef, at: row.at.toISOString(), runtime_kind: row.runtimeKind }));
        this.usageByOwner.set(row.ownerRef, list);
      }
    }

    const policyRows = owner
      ? await db.select().from(assistantRoutePolicies).where(eq(assistantRoutePolicies.ownerRef, owner))
      : await db.select().from(assistantRoutePolicies);
    for (const row of policyRows) {
      const map = this.policiesByOwner.get(row.ownerRef) ?? new Map<string, RoutePolicy>();
      const data = (typeof row.dataJson === 'string' ? JSON.parse(row.dataJson) : row.dataJson) as RoutePolicy;
      map.set(row.policyRef, {
        ...data,
        ref: row.policyRef,
        priority: row.priority,
        state: row.state === 'paused' ? 'paused' : 'active',
        revision: row.revision,
        updated_at: row.updatedAt.toISOString(),
      });
      this.policiesByOwner.set(row.ownerRef, map);
    }
  }

  async settle(): Promise<void> {
    const p = this.pending;
    this.pending = [];
    await Promise.all(p);
  }

  private persistUsage(owner: string, entry: UsageEntry): void {
    if (!this.db) return;
    this.pending.push(
      this.db
        .insert(assistantUsageEntries)
        .values({
          entryRef: entry.ref,
          ownerRef: owner,
          at: new Date(entry.at),
          runtimeKind: entry.runtime_kind,
          dataJson: entry,
          createdAt: new Date(entry.at),
        })
        .onConflictDoUpdate({ target: assistantUsageEntries.entryRef, set: { dataJson: entry },
          setWhere: sql`${assistantUsageEntries.ownerRef} = ${owner} AND ${assistantUsageEntries.dataJson}->>'cost_state' = 'unknown'
            AND ${entry.cost_state} = 'actual' AND ${assistantUsageEntries.dataJson}->>'reservation_ref' = ${entry.reservation_ref ?? null}
            AND ${assistantUsageEntries.dataJson}->>'run_ref' = ${entry.run_ref ?? null}` }),
    );
  }

  private persistPolicy(owner: string, policy: RoutePolicy): void {
    if (!this.db) return;
    const updatedAt = new Date(policy.updated_at);
    this.pending.push(
      this.db
        .insert(assistantRoutePolicies)
        .values({
          policyRef: policy.ref,
          ownerRef: owner,
          priority: policy.priority,
          state: policy.state,
          revision: policy.revision,
          dataJson: policy,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: [assistantRoutePolicies.policyRef],
          set: {
            priority: policy.priority,
            state: policy.state,
            revision: policy.revision,
            dataJson: policy,
            updatedAt,
          },
        }),
    );
  }

  recordUsage(owner: string, input: UsageRecordInput): UsageEntry {
    const entry = sanitizeUsageInput({ ...input, owner_ref: owner, at: input.at ?? this.now() });
    const list = this.usageByOwner.get(owner) ?? [];
    const old = entry.reservation_ref ? list.findIndex(e => e.ref === entry.ref) : -1;
    if (old >= 0) {
      const previous = list[old]!;
      if (previous.reservation_ref !== entry.reservation_ref || previous.run_ref !== entry.run_ref ||
        previous.cost_state !== 'unknown' || entry.cost_state !== 'actual') return structuredClone(previous);
      list[old] = entry;
    } else list.push(entry);
    // Keep bounded in-memory ring of last 10,000 entries per owner
    if (list.length > 10_000) list.splice(0, list.length - 10_000);
    this.usageByOwner.set(owner, list);
    this.persistUsage(owner, entry);
    return structuredClone(entry);
  }

  listUsage(owner: string, since?: string): { entries: UsageEntry[] } {
    let sinceMs: number | undefined;
    if (since !== undefined && since !== '') {
      const parsed = Date.parse(since);
      if (Number.isNaN(parsed)) throw bad('since must be a valid ISO timestamp.');
      sinceMs = parsed;
    }
    const list = this.usageByOwner.get(owner) ?? [];
    const entries = list
      .filter((e) => sinceMs === undefined || Date.parse(e.at) >= sinceMs)
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((e) => structuredClone(e));
    return { entries };
  }

  ensureDefaultPolicies(owner: string): RoutePolicy[] {
    const existing = this.policiesByOwner.get(owner);
    if (existing && existing.size > 0) return this.listPolicies(owner).policies;
    const at = this.now();
    const defaults: RoutePolicy[] = [
      {
        ref: 'route_research_tag',
        name: '研究类任务优先 Claude Code',
        priority: 10,
        match: { tag: '研究' },
        target: { runtime_kind: 'claude_code', model_ref: 'claude-sonnet-4-5' },
        fallback: { runtime_kind: 'pa_native', model_ref: 'openai/gpt-5.4' },
        state: 'active',
        revision: 1,
        updated_at: at,
      },
      {
        ref: 'route_steward_team',
        name: '日常管家编队走原生内核',
        priority: 20,
        match: { team_ref: 'team_daily_steward' },
        target: { runtime_kind: 'pa_native', model_ref: 'openai/gpt-5.4' },
        fallback: { runtime_kind: 'pa_native', model_ref: 'openai/gpt-5.4' },
        state: 'active',
        revision: 1,
        updated_at: at,
      },
      {
        ref: 'route_night_batch',
        name: '夜间批处理走 Herdr Core',
        priority: 30,
        match: { template_name: 'nightly-batch' },
        target: { runtime_kind: 'herdr_core' },
        state: 'paused',
        revision: 1,
        updated_at: at,
      },
      {
        ref: 'route_default',
        name: '默认走原生内核 (pa_native)',
        priority: 100,
        match: {},
        target: { runtime_kind: 'pa_native' },
        fallback: { runtime_kind: 'pa_native' },
        state: 'active',
        revision: 1,
        updated_at: at,
      },
    ];
    const map = new Map<string, RoutePolicy>();
    for (const p of defaults) {
      map.set(p.ref, p);
      this.persistPolicy(owner, p);
    }
    this.policiesByOwner.set(owner, map);
    return this.listPolicies(owner).policies;
  }

  listPolicies(owner: string): { policies: RoutePolicy[] } {
    const map = this.policiesByOwner.get(owner);
    if (!map) return { policies: [] };
    return {
      policies: [...map.values()]
        .sort((a, b) => a.priority - b.priority || a.ref.localeCompare(b.ref))
        .map((p) => structuredClone(p)),
    };
  }

  matchPolicy(
    owner: string,
    probe: { bot_ref?: string; team_ref?: string; tags?: string[]; template_name?: string },
  ): RoutePolicy | undefined {
    const tagSet = new Set((probe.tags ?? []).map((t) => t.trim().replace(/^#/, '').toLowerCase()).filter(Boolean));
    for (const policy of this.listPolicies(owner).policies) {
      if (policy.state !== 'active') continue;
      const m = policy.match;
      if (m.bot_ref && m.bot_ref !== probe.bot_ref) continue;
      if (m.team_ref && m.team_ref !== probe.team_ref) continue;
      if (m.template_name && m.template_name !== probe.template_name) continue;
      if (m.tag && !tagSet.has(m.tag.trim().replace(/^#/, '').toLowerCase())) continue;
      return policy;
    }
    return undefined;
  }

  private normalizeTarget(raw: unknown, fieldName: string): RouteTarget {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad(`${fieldName} must be an object.`);
    const t = raw as Record<string, unknown>;
    const rk = validRuntime(t.runtime_kind);
    if (!rk) throw bad(`${fieldName}.runtime_kind is invalid.`);
    const model = optStr(t.model_ref, 120);
    return { runtime_kind: rk, ...(model ? { model_ref: model } : {}) };
  }

  private normalizeMatch(raw: unknown): RouteMatch {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('match must be an object.');
    const m = raw as Record<string, unknown>;
    const bot_ref = optStr(m.bot_ref, 120);
    const team_ref = optStr(m.team_ref, 120);
    const tag = optStr(m.tag, 24)?.replace(/^#+/, '').trim();
    const template_name = optStr(m.template_name, 120);
    return {
      ...(bot_ref ? { bot_ref } : {}),
      ...(team_ref ? { team_ref } : {}),
      ...(tag ? { tag } : {}),
      ...(template_name ? { template_name } : {}),
    };
  }

  updatePolicy(
    owner: string,
    ref: string,
    patch: RoutePolicyPatch,
    ifMatch?: string,
    assertWritable?: () => void,
  ): RoutePolicy {
    assertWritable?.();
    const map = this.policiesByOwner.get(owner);
    const cur = map?.get(ref);
    if (!cur) throw new ControlPlaneApiError(404, 'not_found', 'Route policy not found.');
    if (ifMatch === undefined || ifMatch === '') {
      throw new ControlPlaneApiError(428, 'precondition_required', 'Updating route policy requires If-Match revision.');
    }
    const expectedRev = Number(ifMatch);
    if (!Number.isInteger(expectedRev) || expectedRev !== cur.revision) {
      throw new ControlPlaneApiError(
        409,
        'revision_conflict',
        'Route policy changed on another surface; refresh before retrying.',
        true,
        'fetch_latest_and_repreview',
      );
    }

    const next: RoutePolicy = structuredClone(cur);
    const changed: string[] = [];

    if (patch.name !== undefined) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!name || [...name].length > 60) throw bad('Route policy name must be 1-60 characters.');
      next.name = name;
      changed.push('name');
    }
    if (patch.priority !== undefined) {
      if (typeof patch.priority !== 'number' || !Number.isInteger(patch.priority)) {
        throw bad('priority must be an integer.');
      }
      next.priority = patch.priority;
      changed.push('priority');
    }
    if (patch.match !== undefined) {
      next.match = this.normalizeMatch(patch.match);
      changed.push('match');
    }
    if (patch.target !== undefined) {
      next.target = this.normalizeTarget(patch.target, 'target');
      changed.push('target');
    }
    if (patch.fallback !== undefined) {
      if (patch.fallback === null) delete next.fallback;
      else next.fallback = this.normalizeTarget(patch.fallback, 'fallback');
      changed.push('fallback');
    }
    if (patch.monthly_cap_minor !== undefined) {
      if (patch.monthly_cap_minor === null) {
        delete next.monthly_cap_minor;
        delete next.spent_minor;
      } else {
        const cap = nonNegInt(patch.monthly_cap_minor);
        if (cap === undefined) throw bad('monthly_cap_minor must be a non-negative integer or null.');
        next.monthly_cap_minor = cap;
      }
      changed.push('monthly_cap_minor');
    }
    if (patch.currency !== undefined) {
      const c = optStr(patch.currency, 8)?.toUpperCase();
      if (!c) throw bad('currency must be a non-empty code.');
      next.currency = c;
      changed.push('currency');
    }
    if (patch.state !== undefined) {
      if (patch.state !== 'active' && patch.state !== 'paused') throw bad('state must be active or paused.');
      next.state = patch.state;
      changed.push('state');
    }

    next.revision = cur.revision + 1;
    next.updated_at = this.now();
    map!.set(ref, next);
    this.persistPolicy(owner, next);

    this.onAudit?.({
      owner,
      event_type: 'route_policy.updated',
      aggregate_ref: ref,
      summary: patch.state
        ? `${patch.state === 'active' ? '启用' : '停用'}路由规则「${next.name}」`
        : `修改路由规则「${next.name}」`,
      detail: { fields: changed.join(','), revision: next.revision },
    });

    return structuredClone(next);
  }

  reorderPolicies(
    owner: string,
    order: Array<{ ref: string; revision: number }>,
    assertWritable?: () => void,
  ): RoutePolicy[] {
    assertWritable?.();
    if (!Array.isArray(order) || order.length === 0) throw bad('order must be a non-empty array.');
    const map = this.policiesByOwner.get(owner);
    if (!map) throw new ControlPlaneApiError(404, 'not_found', 'Route policy not found.');

    const seen = new Set<string>();
    for (const item of order) {
      if (!item || typeof item.ref !== 'string' || !Number.isInteger(item.revision)) {
        throw bad('Each order item requires ref and integer revision.');
      }
      if (seen.has(item.ref)) throw bad(`Duplicate ref in order: ${item.ref}.`);
      seen.add(item.ref);
      const cur = map.get(item.ref);
      if (!cur) throw new ControlPlaneApiError(404, 'not_found', `Route policy not found: ${item.ref}.`);
      if (cur.revision !== item.revision) {
        throw new ControlPlaneApiError(
          409,
          'revision_conflict',
          'Route policy changed on another surface; refresh before reordering.',
          true,
          'fetch_latest_and_repreview',
        );
      }
    }

    const updatedAt = this.now();
    order.forEach((item, index) => {
      const cur = map.get(item.ref)!;
      const nextPriority = (index + 1) * 10;
      if (cur.priority !== nextPriority) {
        const next: RoutePolicy = {
          ...cur,
          priority: nextPriority,
          revision: cur.revision + 1,
          updated_at: updatedAt,
        };
        map.set(item.ref, next);
        this.persistPolicy(owner, next);
      }
    });

    this.onAudit?.({
      owner,
      event_type: 'route_policy.reordered',
      aggregate_ref: order[0]!.ref,
      summary: '调整路由规则优先级顺序',
      detail: { order: order.map((o) => o.ref).join(',') },
    });

    return this.listPolicies(owner).policies;
  }
}

export async function dispatchUsageRoutingRoutes(
  request: Request,
  url: URL,
  owner: string,
  service: UsageRoutingService,
  assertWritable: () => void,
  jsonWithCors: (data: unknown, init?: ResponseInit) => Response,
  quotas?: () => { quota_windows: unknown[]; header_quotas: unknown[] },
): Promise<Response | undefined> {
  const method = request.method.toUpperCase();

  if (url.pathname === '/v1/usage' && method === 'GET') {
    const since = url.searchParams.get('since') ?? undefined;
    return jsonWithCors({ ...service.listUsage(owner, since), ...quotas?.() });
  }

  if (url.pathname === '/v1/route-policies' && method === 'GET') {
    return jsonWithCors(service.listPolicies(owner));
  }

  if (url.pathname === '/v1/route-policies/reorder' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { order?: Array<{ ref: string; revision: number }> };
    const policies = service.reorderPolicies(owner, body.order ?? [], assertWritable);
    return jsonWithCors({ policies });
  }

  const patchMatch = url.pathname.match(/^\/v1\/route-policies\/([^/]+)$/);
  if (patchMatch && method === 'PATCH') {
    const body = (await request.json().catch(() => ({}))) as RoutePolicyPatch;
    const ifMatch = request.headers.get('if-match') ?? undefined;
    const policy = service.updatePolicy(owner, decodeURIComponent(patchMatch[1]!), body, ifMatch, assertWritable);
    return jsonWithCors({ policy });
  }

  return undefined;
}
