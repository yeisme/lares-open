import type { RunBudget, RunBudgetScopeKind, RunBudgetStatus, RunBudgetUsage } from '@pa/contracts'
import { RUN_BUDGET_SCHEMA, deriveRunBudgetState } from '@pa/contracts'
import { OrchestrationApiError } from '@pa/api-client/orchestration-http'
import { type RunBudgetPutInput, type BudgetsTransport } from '@pa/api-client/budgets-api'


// ------------------------------------------------------------------ 演示（仅 ?mode=mock）

interface MockRow {
  budget: RunBudget
  usage: RunBudgetUsage
}

export class MockBudgetsTransport implements BudgetsTransport {
  private rows = new Map<string, MockRow>()
  constructor() {
    // 演示：研究小组已经用掉 8/10 次（预警），另有 3 次调用没有上报用量
    this.rows.set('team:team_research_cell', {
      budget: { schema: RUN_BUDGET_SCHEMA, scope: { kind: 'team', ref: 'team_research_cell' }, runs_per_day: 10, tokens_per_day: 200000, warn_ratio: 0.8, on_exceed: 'pause', revision: 1 },
      usage: { runs_hour: 2, runs_day: 8, tokens_known_day: 52000, unknown_calls_day: 3 },
    })
  }
  private status(row: MockRow): RunBudgetStatus {
    return { budget: { ...row.budget, scope: { ...row.budget.scope } }, usage: { ...row.usage }, state: deriveRunBudgetState(row.budget, row.usage) }
  }
  async get(kind: RunBudgetScopeKind, ref: string) {
    const row = this.rows.get(`${kind}:${ref}`)
    return row ? this.status(row) : null
  }
  async put(kind: RunBudgetScopeKind, ref: string, input: RunBudgetPutInput) {
    const key = `${kind}:${ref}`
    const prev = this.rows.get(key)
    for (const k of ['runs_per_hour', 'runs_per_day', 'tokens_per_day'] as const) {
      const v = input[k]
      if (v !== undefined && v !== null && (!Number.isInteger(v) || v < 1)) throw new OrchestrationApiError(400, 'invalid_argument', '上限需要是不小于 1 的整数。')
    }
    if (input.warn_ratio !== undefined && !(input.warn_ratio > 0 && input.warn_ratio <= 1)) throw new OrchestrationApiError(400, 'invalid_argument', '提醒比例需要在 0 到 1 之间。')
    const base: RunBudget = prev?.budget ?? { schema: RUN_BUDGET_SCHEMA, scope: { kind, ref }, warn_ratio: 0.8, on_exceed: 'pause', revision: 0 }
    const budget: RunBudget = { ...base, revision: base.revision + 1 }
    for (const k of ['runs_per_hour', 'runs_per_day', 'tokens_per_day'] as const) {
      if (input[k] === null) delete budget[k]
      else if (input[k] !== undefined) budget[k] = input[k]
    }
    if (input.warn_ratio !== undefined) budget.warn_ratio = input.warn_ratio
    if (budget.runs_per_hour === undefined && budget.runs_per_day === undefined && budget.tokens_per_day === undefined) throw new OrchestrationApiError(400, 'invalid_argument', '至少要保留一项上限。')
    const row: MockRow = { budget, usage: prev?.usage ?? { runs_hour: 0, runs_day: 0, tokens_known_day: 0, unknown_calls_day: 0 } }
    this.rows.set(key, row)
    return this.status(row)
  }
  async remove(kind: RunBudgetScopeKind, ref: string) {
    this.rows.delete(`${kind}:${ref}`)
  }
  async resume(kind: RunBudgetScopeKind, ref: string) {
    const row = this.rows.get(`${kind}:${ref}`)
    if (!row) throw new OrchestrationApiError(404, 'not_found', '还没有设置上限。')
    const { paused_at: _p, ...rest } = row.budget
    row.budget = { ...rest, revision: row.budget.revision + 1 }
    return this.status(row)
  }
}
