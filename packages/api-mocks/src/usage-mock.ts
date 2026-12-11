import {
  type RoutePolicy,
  type RoutePolicyPatch,
  type RuntimeKind,
  type UsageEntry,
  normalizeRoutePolicy,
  normalizeUsageEntry,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import type { MockAuditLedger } from './audit-mock'

/**
 * Mock 用量账本与路由规则。账本锚定快照 generated_at（不读墙钟），30 天确定性种子。
 * 演示冲突：规则 route_shared_edit 第一次保存必然被「另一端」抢先修改而返回 revision_conflict，第二次（用最新版本）成功。
 */

export const MOCK_CONFLICT_ROUTE_REF = 'route_shared_edit'

function fail(code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({ code: code as never, message, retryable: false, recovery, correlation_id: `corr_mock_${code}` })
}

interface Profile {
  run: string
  bot?: string
  team?: string
  rt: RuntimeKind
  provider: string
  model: string
  route: string
  /** 每千 tokens 的最小货币单位：[输入, 输出] */
  rate: [number, number]
}
const PROFILES: Profile[] = [
  { run: 'run_team_lead_04', bot: 'bot_research_lead', team: 'team_research_cell', rt: 'pa_native', provider: 'prov_openai', model: 'openai/gpt-5.4', route: 'route_default', rate: [2, 6] },
  { run: 'run_sub_research_05', bot: 'bot_research_lead', team: 'team_research_cell', rt: 'codex', provider: 'prov_openai', model: 'gpt-5-codex', route: 'route_research_tag', rate: [9, 30] },
  { run: 'run_sub_research_06', bot: 'bot_research_lead', team: 'team_research_cell', rt: 'claude_code', provider: 'prov_anthropic', model: 'claude-sonnet-4-5', route: 'route_research_tag', rate: [11, 38] },
  { run: 'run_steward_07', bot: 'bot_hermes_steward', team: 'team_daily_steward', rt: 'codex', provider: 'prov_openai', model: 'gpt-5-codex', route: 'route_shared_edit', rate: [9, 30] },
  { run: 'run_steward_done_08', bot: 'bot_hermes_steward', team: 'team_daily_steward', rt: 'pa_native', provider: 'prov_openai', model: 'openai/gpt-5.4', route: 'route_default', rate: [2, 6] },
  { run: 'run_hist', bot: 'bot_pinax_archivist', rt: 'pa_native', provider: 'prov_openai', model: 'openai/gpt-5.4', route: 'route_default', rate: [2, 6] },
  { run: 'run_hist', bot: 'bot_pinax_archivist', rt: 'herdr_core', provider: 'prov_local', model: 'local-small', route: 'route_night_batch', rate: [1, 2] },
]

const HOUR = 3_600_000

/** 每个模型的速度画像：[首字毫秒, 输出 tok/s, 缓存命中比例]，用单独的随机流，不改动既有金额与 tokens */
const SPEED: Record<string, [number, number, number]> = {
  'openai/gpt-5.4': [520, 68, 0.32],
  'gpt-5-codex': [1150, 54, 0.46],
  'claude-sonnet-4-5': [880, 61, 0.58],
  'local-small': [190, 140, 0],
}

export function seedUsage(anchorIso: string): UsageEntry[] {
  const anchor = Date.parse(anchorIso)
  const out: UsageEntry[] = []
  let s = 20261108
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
  let t = 77011
  const rnd2 = () => {
    t = (t * 1103515245 + 12345) % 2147483648
    return t / 2147483648
  }
  for (let d = 0; d < 30; d++) {
    for (let i = 0; i < 3; i++) {
      const k = d * 3 + i
      const p = PROFILES[k % PROFILES.length]!
      const real = p.run !== 'run_hist' && d < 4
      const input = Math.round(2000 + rnd() * 40000)
      const output = Math.round(500 + rnd() * 8000)
      // 最老的一段 Claude Code 用量按美元计，用来演示多币种分开显示
      const usd = p.rt === 'claude_code' && d >= 20
      const base = Math.round((input / 1000) * p.rate[0] + (output / 1000) * p.rate[1])
      const slot = k % 10
      const state = slot === 0 ? 'unknown' : slot <= 2 ? 'estimated' : 'actual'
      const e = normalizeUsageEntry({
        ref: `use_${String(k).padStart(4, '0')}`,
        at: new Date(anchor - (d * 24 + 1 + i * 5) * HOUR).toISOString(),
        run_ref: real ? p.run : `run_hist_${String(k).padStart(3, '0')}`,
        bot_ref: p.bot,
        team_ref: p.team,
        runtime_kind: p.rt,
        provider_ref: p.provider,
        model_ref: p.model,
        route_ref: p.route,
        input_tokens: input,
        output_tokens: output,
        ...(state === 'unknown' ? {} : { cost_minor: usd ? Math.max(1, Math.round(base / 7)) : base, currency: usd ? 'USD' : 'CNY' }),
        cost_state: state,
        ...perfOf(k, p, input, output, rnd2),
      })
      if (e) out.push(e)
    }
  }
  return out
}

const SEED_POLICIES: Record<string, unknown>[] = [
  { ref: 'route_research_tag', name: '研究类任务走 Claude Code', priority: 10, match: { tag: '研究' }, target: { runtime_kind: 'claude_code', model_ref: 'claude-sonnet-4-5' }, fallback: { runtime_kind: 'codex', model_ref: 'gpt-5-codex' }, monthly_cap_minor: 20000, currency: 'CNY', spent_minor: 13840, state: 'active', revision: 2, updated_at: '2026-11-06T09:00:00Z' },
  { ref: MOCK_CONFLICT_ROUTE_REF, name: '日常管家走 Codex（共享规则）', priority: 20, match: { team_ref: 'team_daily_steward' }, target: { runtime_kind: 'codex', model_ref: 'gpt-5-codex' }, state: 'active', revision: 3, updated_at: '2026-11-07T08:30:00Z' },
  { ref: 'route_night_batch', name: '夜间批处理走本地模型', priority: 30, match: { template_name: 'nightly-batch' }, target: { runtime_kind: 'herdr_core', model_ref: 'local-small' }, state: 'paused', revision: 1, updated_at: '2026-11-05T22:00:00Z' },
  { ref: 'route_default', name: '默认走原生内核', priority: 100, match: {}, target: { runtime_kind: 'pa_native', model_ref: 'openai/gpt-5.4' }, monthly_cap_minor: 5000, currency: 'CNY', spent_minor: 1260, state: 'active', revision: 1, updated_at: '2026-11-01T08:00:00Z' },
]

export class MockUsageLedger {
  private entries: UsageEntry[] = []
  private policies = new Map<string, RoutePolicy>()
  private conflictServed = false

  constructor(
    readonly features: { usage: boolean; routes: boolean },
    anchorIso: string,
    private readonly audit: MockAuditLedger,
    now: () => string,
  ) {
    this.now = now
    if (features.usage) this.entries = seedUsage(anchorIso)
    if (features.routes) {
      for (const raw of SEED_POLICIES) {
        const p = normalizeRoutePolicy(raw)
        if (p) this.policies.set(p.ref, p)
      }
    }
  }

  private readonly now: () => string

  list(since?: string): UsageEntry[] {
    if (!this.features.usage) fail('capability_missing', 'Capability usage_ledger is not declared.')
    return this.entries.filter((e) => !since || e.at >= since).map((e) => structuredClone(e))
  }

  listPolicies(): RoutePolicy[] {
    if (!this.features.routes) fail('capability_missing', 'Capability route_policies is not declared.')
    return [...this.policies.values()].sort((a, b) => a.priority - b.priority || a.ref.localeCompare(b.ref)).map((p) => structuredClone(p))
  }

  update(ref: string, patch: RoutePolicyPatch, expectedRevision: number): RoutePolicy {
    if (!this.features.routes) fail('capability_missing', 'Capability route_policies is not declared.')
    const cur = this.policies.get(ref)
    if (!cur) fail('not_found', 'Route policy not found.', 'inspect_status')
    if (ref === MOCK_CONFLICT_ROUTE_REF && !this.conflictServed) {
      // 模拟另一端先行修改
      this.conflictServed = true
      this.policies.set(ref, { ...cur, revision: cur.revision + 1, updated_at: this.now() })
      fail('revision_conflict', 'Route policy changed since you loaded it.', 'fetch_latest_and_repreview')
    }
    if (cur.revision !== expectedRevision) fail('revision_conflict', 'Route policy changed since you loaded it.', 'fetch_latest_and_repreview')
    if (patch.name !== undefined && !patch.name.trim()) fail('invalid_argument', 'Name must not be empty.')
    const merged: Record<string, unknown> = { ...cur, ...patch, revision: cur.revision + 1, updated_at: this.now() }
    if (patch.fallback === null) delete merged.fallback
    if (patch.monthly_cap_minor === null) {
      delete merged.monthly_cap_minor
      delete merged.spent_minor
    }
    const next = normalizeRoutePolicy(merged)
    if (!next) fail('invalid_argument', 'Invalid route policy.')
    this.policies.set(ref, next)
    const changed = Object.keys(patch).join(',')
    this.audit.record({
      actor: { kind: 'user', ref: 'yeisme', label: '你' },
      event_type: 'route_policy.updated',
      aggregate_kind: 'route_policy',
      aggregate_ref: ref,
      summary: patch.state ? `${patch.state === 'active' ? '启用' : '停用'}路由规则「${next.name}」` : `修改路由规则「${next.name}」`,
      outcome: 'ok',
      detail: { fields: changed, revision: next.revision },
      occurred_at: this.now(),
    })
    return structuredClone(next)
  }

  reorder(order: { ref: string; expectedRevision: number }[]): RoutePolicy[] {
    if (!this.features.routes) fail('capability_missing', 'Capability route_policies is not declared.')
    for (const o of order) {
      const cur = this.policies.get(o.ref)
      if (!cur) fail('not_found', 'Route policy not found.', 'inspect_status')
      if (cur.revision !== o.expectedRevision) fail('revision_conflict', 'Route policy changed since you loaded it.', 'fetch_latest_and_repreview')
    }
    order.forEach((o, i) => {
      const cur = this.policies.get(o.ref)!
      const priority = (i + 1) * 10
      if (cur.priority !== priority) this.policies.set(o.ref, { ...cur, priority, revision: cur.revision + 1, updated_at: this.now() })
    })
    this.audit.record({
      actor: { kind: 'user', ref: 'yeisme', label: '你' },
      event_type: 'route_policy.reordered',
      aggregate_kind: 'route_policy',
      aggregate_ref: order[0]?.ref ?? '',
      summary: '调整路由规则的先后顺序',
      outcome: 'ok',
      detail: { order: order.map((o) => o.ref).join(',') },
      occurred_at: this.now(),
    })
    return this.listPolicies()
  }
}

/** 速度字段：约 15% 没测到（演示「部分覆盖」），少量出错 / 超时 */
function perfOf(k: number, p: Profile, input: number, output: number, rnd: () => number): Record<string, unknown> {
  const roll = rnd()
  const [ttft0, tps0, cache0] = SPEED[p.model] ?? [800, 50, 0.2]
  const ttft = Math.round(ttft0 * (0.55 + rnd() * 1.4) + (rnd() < 0.08 ? 4000 * rnd() : 0))
  const tps = tps0 * (0.6 + rnd() * 0.8)
  const gen = Math.round((output / tps) * 1000)
  const queue = Math.round(rnd() < 0.7 ? rnd() * 300 : 600 + rnd() * 5000)
  const cacheRead = Math.round(input * cache0 * (0.4 + rnd() * 1.1))
  const reasoning = p.model === 'gpt-5-codex' || p.model === 'claude-sonnet-4-5' ? Math.round(output * (0.2 + rnd() * 0.9)) : 0
  const base = { cache_read_tokens: cacheRead, cache_write_tokens: Math.round(input * 0.05 * rnd()), reasoning_tokens: reasoning, stream: p.rt !== 'herdr_core' }
  if (roll < 0.15) return base // 没测到速度
  // 出错 / 超时按序号固定落点（约 4% + 2%），小样本里也不会忽高忽低
  const outcome = k % 47 === 9 ? 'timeout' : k % 23 === 4 ? 'error' : k % 23 === 0 ? 'unknown' : 'ok'
  return { ...base, ttft_ms: ttft, latency_ms: ttft + gen, queue_ms: queue, outcome }
}
