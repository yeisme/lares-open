import { type RoutePolicy, type RoutePolicyPatch, type UsageEntry, normalizeRoutePolicies, normalizeRoutePolicy, normalizeUsageList } from '@pa/contracts'

export { normalizeRoutePolicies, normalizeRoutePolicy, normalizeUsageList }

/**
 * 用量账本与路由规则（assistant.usage_routing.v1）的传输接口。
 * 只读账本；规则写入带 If-Match（revision），冲突抛 revision_conflict；写入后调用方重拉列表，不做乐观更新。
 * 缺 capability（usage_ledger / route_policies）时 mock 抛 capability_missing；UI 在未声明时根本不调用。
 */
export interface UsageTransport {
  listUsage(query?: { since?: string }): Promise<{ entries: UsageEntry[] }>
  listRoutePolicies(): Promise<{ policies: RoutePolicy[] }>
  updateRoutePolicy(ref: string, patch: RoutePolicyPatch, opts: { expectedRevision: number }): Promise<RoutePolicy>
  /** 按给定顺序重排优先级（原子：任何一条 revision 不符整体冲突） */
  reorderRoutePolicies(order: { ref: string; expectedRevision: number }[]): Promise<{ policies: RoutePolicy[] }>
}
