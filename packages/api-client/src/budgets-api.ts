import type { RunBudgetScopeKind, RunBudgetStatus } from '@pa/contracts'
import { defaultBaseUrl, OrchestrationApiError, callOrchestration } from './orchestration-http'

/**
 * lares.run_budget.v1 传输层。
 * GET    /v1/budgets/:kind/:ref          -> RunBudgetStatus（404 `not_found` = 还没设上限 → null）
 * PUT    /v1/budgets/:kind/:ref          RunBudgetInput
 * DELETE /v1/budgets/:kind/:ref
 * POST   /v1/budgets/:kind/:ref/resume   -> RunBudgetStatus
 * 未知用量（`unknown_calls_day`）单列，不折算为 0。
 */
/** PUT 体：缺省 = 保持原值，`null` = 清除该项上限；至少要留一项上限 */
export type RunBudgetPutInput = { [K in 'runs_per_hour' | 'runs_per_day' | 'tokens_per_day']?: number | null } & { warn_ratio?: number }

export interface BudgetsTransport {
  get(kind: RunBudgetScopeKind, ref: string): Promise<RunBudgetStatus | null>
  put(kind: RunBudgetScopeKind, ref: string, input: RunBudgetPutInput): Promise<RunBudgetStatus>
  remove(kind: RunBudgetScopeKind, ref: string): Promise<void>
  resume(kind: RunBudgetScopeKind, ref: string): Promise<RunBudgetStatus>
}

const enc = encodeURIComponent
const path = (kind: RunBudgetScopeKind, ref: string) => `/v1/budgets/${enc(kind)}/${enc(ref)}`
/** 服务端可能直接返回 RunBudgetStatus，也可能包一层 `{ status }` */
const unwrap = (r: unknown): RunBudgetStatus => (r as { status?: RunBudgetStatus } | null)?.status && typeof (r as { status: unknown }).status === 'object' ? (r as { status: RunBudgetStatus }).status : (r as RunBudgetStatus)

export class HttpBudgetsTransport implements BudgetsTransport {
  constructor(private readonly baseUrl = '') {}
  async get(kind: RunBudgetScopeKind, ref: string) {
    try {
      return unwrap(await callOrchestration(this.baseUrl, path(kind, ref)))
    } catch (e) {
      if (e instanceof OrchestrationApiError && e.status === 404 && e.code === 'not_found') return null
      throw e
    }
  }
  async put(kind: RunBudgetScopeKind, ref: string, input: RunBudgetPutInput) {
    return unwrap(await callOrchestration(this.baseUrl, path(kind, ref), { method: 'PUT', body: input }))
  }
  async remove(kind: RunBudgetScopeKind, ref: string) {
    await callOrchestration(this.baseUrl, path(kind, ref), { method: 'DELETE' })
  }
  async resume(kind: RunBudgetScopeKind, ref: string) {
    return unwrap(await callOrchestration(this.baseUrl, `${path(kind, ref)}/resume`, { method: 'POST', body: {} }))
  }
}

export function createBudgetsTransport(opts: { baseUrl?: string } = {}): BudgetsTransport {
  return new HttpBudgetsTransport(opts.baseUrl ?? defaultBaseUrl())
}
