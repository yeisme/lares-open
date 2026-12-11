/**
 * assistant.usage_routing.v1 的客户端投影：用量账本（花费 / tokens）与运行时路由规则。
 * 由控制面生产；客户端只投影。花费一律用最小货币单位的整数；缺失 = 未知，永远不折算成 0，
 * 「实际」与「估算」不在客户端相加。
 */
import { RUNTIME_KINDS, type RuntimeKind } from './runtime-todo'

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const optStr = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const nonNegInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined)
const runtimeKind = (v: unknown): RuntimeKind => ((RUNTIME_KINDS as readonly string[]).includes(String(v)) ? (v as RuntimeKind) : 'unsupported')

export const USAGE_COST_STATES = ['actual', 'estimated', 'unknown'] as const
export type UsageCostState = (typeof USAGE_COST_STATES)[number]

export interface UsageEntry {
  ref: string
  /** ISO 时间 */
  at: string
  run_ref?: string
  bot_ref?: string
  team_ref?: string
  runtime_kind: RuntimeKind
  provider_ref?: string
  model_ref?: string
  route_ref?: string
  input_tokens?: number
  output_tokens?: number
  /** 最小货币单位的整数（如 分）；cost_state=unknown 时一定缺省 */
  cost_minor?: number
  currency?: string
  cost_state: UsageCostState
  /** 以下为速度与 token 细分，全部可选；缺省 = 这条没测到，不按 0 算 */
  cache_read_tokens?: number
  cache_write_tokens?: number
  reasoning_tokens?: number
  /** 整个请求耗时（毫秒） */
  latency_ms?: number
  /** 首个 token 到达耗时（毫秒） */
  ttft_ms?: number
  /** 排队等待（毫秒） */
  queue_ms?: number
  outcome?: UsageOutcome
  stream?: boolean
}

export const USAGE_OUTCOMES = ['ok', 'error', 'timeout', 'unknown'] as const
export type UsageOutcome = (typeof USAGE_OUTCOMES)[number]
/** 单条耗时的上限：超过一天的数字当作坏数据丢掉 */
const msOf = (v: unknown) => {
  const n = nonNegInt(v)
  return n !== undefined && n <= 86_400_000 ? n : undefined
}

export function normalizeUsageEntry(raw: unknown): UsageEntry | undefined {
  const e = rec(raw)
  const ref = optStr(e.ref)
  const at = optStr(e.at, 40)
  if (!ref || !at || Number.isNaN(new Date(at).getTime())) return undefined
  const cost = nonNegInt(e.cost_minor)
  const currency = optStr(e.currency, 8)?.toUpperCase()
  const claimed = (USAGE_COST_STATES as readonly string[]).includes(String(e.cost_state)) ? (e.cost_state as UsageCostState) : 'unknown'
  // 声称有金额却缺数字 / 缺币种：只能算「未知」，不补 0
  const known = claimed !== 'unknown' && cost !== undefined && currency !== undefined
  return {
    ref,
    at,
    ...(optStr(e.run_ref) ? { run_ref: optStr(e.run_ref) } : {}),
    ...(optStr(e.bot_ref) ? { bot_ref: optStr(e.bot_ref) } : {}),
    ...(optStr(e.team_ref) ? { team_ref: optStr(e.team_ref) } : {}),
    runtime_kind: runtimeKind(e.runtime_kind),
    ...(optStr(e.provider_ref) ? { provider_ref: optStr(e.provider_ref) } : {}),
    ...(optStr(e.model_ref) ? { model_ref: optStr(e.model_ref) } : {}),
    ...(optStr(e.route_ref) ? { route_ref: optStr(e.route_ref) } : {}),
    ...(nonNegInt(e.input_tokens) !== undefined ? { input_tokens: nonNegInt(e.input_tokens) } : {}),
    ...(nonNegInt(e.output_tokens) !== undefined ? { output_tokens: nonNegInt(e.output_tokens) } : {}),
    ...(known ? { cost_minor: cost, currency } : {}),
    cost_state: known ? claimed : 'unknown',
    ...perfFields(e),
  }
}

function perfFields(e: Record<string, unknown>): Partial<UsageEntry> {
  const out: Partial<UsageEntry> = {}
  for (const k of ['cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens'] as const) {
    const n = nonNegInt(e[k])
    if (n !== undefined) out[k] = n
  }
  for (const k of ['latency_ms', 'ttft_ms', 'queue_ms'] as const) {
    const n = msOf(e[k])
    if (n !== undefined) out[k] = n
  }
  // 首字晚于整体完成是坏数据：两个都不要，免得算出负的输出速度
  if (out.ttft_ms !== undefined && out.latency_ms !== undefined && out.ttft_ms > out.latency_ms) {
    delete out.ttft_ms
    delete out.latency_ms
  }
  if ((USAGE_OUTCOMES as readonly string[]).includes(String(e.outcome))) out.outcome = e.outcome as UsageOutcome
  if (typeof e.stream === 'boolean') out.stream = e.stream
  return out
}

export function normalizeUsageList(raw: unknown): UsageEntry[] {
  const list = rec(raw).entries
  return (Array.isArray(list) ? list : []).map(normalizeUsageEntry).filter((x): x is UsageEntry => Boolean(x))
}

export const ROUTE_POLICY_STATES = ['active', 'paused'] as const
export type RoutePolicyState = (typeof ROUTE_POLICY_STATES)[number]

export interface RouteMatch {
  bot_ref?: string
  team_ref?: string
  tag?: string
  template_name?: string
}
export interface RouteTarget {
  runtime_kind: RuntimeKind
  model_ref?: string
}

export interface RoutePolicy {
  ref: string
  name: string
  /** 整数，越小越先匹配 */
  priority: number
  match: RouteMatch
  target: RouteTarget
  fallback?: RouteTarget
  monthly_cap_minor?: number
  currency?: string
  spent_minor?: number
  state: RoutePolicyState
  revision: number
  updated_at: string
}

function normalizeTarget(raw: unknown): RouteTarget {
  const t = rec(raw)
  return { runtime_kind: runtimeKind(t.runtime_kind), ...(optStr(t.model_ref) ? { model_ref: optStr(t.model_ref) } : {}) }
}

export function normalizeRoutePolicy(raw: unknown): RoutePolicy | undefined {
  const p = rec(raw)
  const ref = optStr(p.ref)
  if (!ref) return undefined
  const m = rec(p.match)
  const match: RouteMatch = {
    ...(optStr(m.bot_ref) ? { bot_ref: optStr(m.bot_ref) } : {}),
    ...(optStr(m.team_ref) ? { team_ref: optStr(m.team_ref) } : {}),
    ...(optStr(m.tag, 24) ? { tag: optStr(m.tag, 24)!.replace(/^#/, '') } : {}),
    ...(optStr(m.template_name) ? { template_name: optStr(m.template_name) } : {}),
  }
  const cap = nonNegInt(p.monthly_cap_minor)
  const spent = nonNegInt(p.spent_minor)
  return {
    ref,
    name: optStr(p.name, 60) ?? ref,
    priority: typeof p.priority === 'number' && Number.isInteger(p.priority) ? p.priority : 1000,
    match,
    target: normalizeTarget(p.target),
    ...(p.fallback ? { fallback: normalizeTarget(p.fallback) } : {}),
    ...(cap !== undefined ? { monthly_cap_minor: cap } : {}),
    ...(optStr(p.currency, 8) ? { currency: optStr(p.currency, 8)!.toUpperCase() } : {}),
    ...(spent !== undefined ? { spent_minor: spent } : {}),
    // 未知状态按停用处理：不让一条看不懂的规则生效
    state: p.state === 'active' ? 'active' : 'paused',
    revision: nonNegInt(p.revision) ?? 0,
    updated_at: optStr(p.updated_at, 40) ?? new Date(0).toISOString(),
  }
}

export function normalizeRoutePolicies(raw: unknown): RoutePolicy[] {
  const list = rec(raw).policies
  return (Array.isArray(list) ? list : []).map(normalizeRoutePolicy).filter((x): x is RoutePolicy => Boolean(x))
}

/** 可写字段（PATCH 体）；match 整体替换 */
export interface RoutePolicyPatch {
  name?: string
  priority?: number
  match?: RouteMatch
  target?: RouteTarget
  fallback?: RouteTarget | null
  monthly_cap_minor?: number | null
  currency?: string
  state?: RoutePolicyState
}
