import { useMemo, useState } from 'react'
import { CheckCircle2, Lock, RefreshCw, Search, ShieldAlert, ShieldCheck } from 'lucide-react'
import { EmptyLiveState, StatusPill, type SemanticStatus } from '../../primitives'
import {
  MOCK_GOALS,
  isPlaybookMockMode,
  type CompletionEvidence,
  type GoalItem,
  type GoalStatus,
} from './playbooks-mock-data'

export interface GoalTrackerPanelProps {
  mockMode?: boolean
  queryOverride?: string
  initialGoals?: GoalItem[]
  onSelectGoal?: (goal: GoalItem) => void
  className?: string
}

const GOAL_STATUS_TO_SEMANTIC: Record<GoalStatus, SemanticStatus> = {
  done: 'done',
  active: 'working',
  blocked: 'failed',
  unknown: 'unknown',
}

const GOAL_STATUS_LABELS: Record<GoalStatus, string> = {
  active: '进行中',
  blocked: '已阻塞',
  unknown: '状态未知',
  done: '已完成',
}

export function getMissingEvidenceReasons(evidence: CompletionEvidence): string[] {
  const missing: string[] = []
  if (!evidence.testsPassed) missing.push('单元测试未通过 (testsPassed=false)')
  if (!evidence.typecheckPassed) missing.push('TypeScript 类型检查未通过')
  if (!evidence.lintPassed) missing.push('UI/Lint 门禁未通过')
  if (!evidence.artifactPath) missing.push('缺少集成证据包路径 (temp/integration-test-runs/<id>/summary.json)')
  if (!evidence.verified) missing.push('CompletionEvidence 尚未签名核验 (verified=false)')
  return missing
}

export function GoalTrackerPanel({
  mockMode,
  queryOverride,
  initialGoals,
  onSelectGoal,
  className = '',
}: GoalTrackerPanelProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const [goals, setGoals] = useState<GoalItem[]>(() =>
    initialGoals ?? (isMock ? MOCK_GOALS : []),
  )
  const [statusFilter, setStatusFilter] = useState<GoalStatus | 'all'>('all')
  const [search, setSearch] = useState('')
  const [gateErrors, setGateErrors] = useState<Record<string, string>>({})

  const filteredGoals = useMemo(() => {
    const q = search.trim().toLowerCase()
    return goals.filter((goal) => {
      if (statusFilter !== 'all' && goal.status !== statusFilter) return false
      if (!q) return true
      return (
        goal.title.toLowerCase().includes(q) ||
        goal.owner.toLowerCase().includes(q) ||
        goal.id.toLowerCase().includes(q)
      )
    })
  }, [goals, statusFilter, search])

  if (!isMock && !initialGoals) {
    return (
      <EmptyLiveState
        title="目标追踪器（Live Mode 未连接）"
        description="Fail-Closed：未连接实时目标控制面，绝不捏造虚假目标数据；追加 ?mode=mock 可预览完整交互。"
        className={className}
      />
    )
  }

  function handleAttemptMarkDone(goal: GoalItem) {
    const missing = getMissingEvidenceReasons(goal.evidence)
    if (missing.length > 0) {
      setGateErrors((prev) => ({
        ...prev,
        [goal.id]: `CompletionEvidence 门禁拦截：无法标记完成 — ${missing.join('；')}`,
      }))
      return
    }
    setGateErrors((prev) => {
      const next = { ...prev }
      delete next[goal.id]
      return next
    })
    setGoals((prev) =>
      prev.map((item) =>
        item.id === goal.id ? { ...item, status: 'done', progressPct: 100 } : item,
      ),
    )
  }

  function handleReconcileGoal(goalId: string) {
    setGoals((prev) =>
      prev.map((item) =>
        item.id === goalId
          ? {
              ...item,
              status: 'active',
              reconcileReason: undefined,
              updatedAt: '2026-12-11T15:00:00Z',
            }
          : item,
      ),
    )
  }

  function handleVerifyEvidenceForMock(goalId: string) {
    setGoals((prev) =>
      prev.map((item) =>
        item.id === goalId
          ? {
              ...item,
              evidence: {
                testsPassed: true,
                typecheckPassed: true,
                lintPassed: true,
                artifactPath: `temp/integration-test-runs/${goalId}/summary.json`,
                verifier: 'owner-manual-gate',
                verifiedAt: '2026-12-11T15:01:00Z',
                verified: true,
              },
            }
          : item,
      ),
    )
    setGateErrors((prev) => {
      const next = { ...prev }
      delete next[goalId]
      return next
    })
  }

  return (
    <section
      data-testid="goal-tracker-panel"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            多目标追踪与 CompletionEvidence 门禁
          </h2>
          <p className="text-xs text-muted-foreground">
            仅当全部证据核验通过才允许标记完成；未知状态仅支持显式对账。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索目标"
              data-testid="goal-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索目标或负责人..."
              className="h-8 rounded-md border border-hairline bg-surface-raised pl-8 pr-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>

          <div className="flex items-center gap-1 rounded-md border border-hairline bg-surface-sunken p-0.5">
            {(['all', 'active', 'blocked', 'unknown', 'done'] as const).map((status) => (
              <button
                key={status}
                type="button"
                data-testid={`goal-filter-${status}`}
                onClick={() => setStatusFilter(status)}
                className={`rounded px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  statusFilter === status
                    ? 'bg-card text-foreground shadow-hud-control'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {status === 'all' ? '全部' : GOAL_STATUS_LABELS[status]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredGoals.length === 0 ? (
        <p className="rounded-md border border-hairline bg-surface-sunken px-3 py-6 text-center text-xs text-muted-foreground">
          当前筛选条件下暂无匹配目标。
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {filteredGoals.map((goal) => {
            const missing = getMissingEvidenceReasons(goal.evidence)
            const gateError = gateErrors[goal.id]
            return (
              <li
                key={goal.id}
                data-testid={`goal-card-${goal.id}`}
                className="flex flex-col gap-2.5 rounded-md border border-hairline bg-surface-raised p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectGoal?.(goal)}
                        className="text-left text-sm font-medium text-foreground hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {goal.title}
                      </button>
                      <StatusPill
                        status={GOAL_STATUS_TO_SEMANTIC[goal.status]}
                        label={GOAL_STATUS_LABELS[goal.status]}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-muted-foreground">
                      <span>id: {goal.id}</span>
                      <span>owner: {goal.owner}</span>
                      <span className="tabular-nums">进度: {goal.progressPct}%</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {goal.status === 'unknown' ? (
                      <button
                        type="button"
                        data-testid={`goal-reconcile-${goal.id}`}
                        onClick={() => handleReconcileGoal(goal.id)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>对账 (Reconcile)</span>
                      </button>
                    ) : null}

                    {goal.status !== 'done' && missing.length > 0 && isMock ? (
                      <button
                        type="button"
                        data-testid={`goal-verify-evidence-${goal.id}`}
                        onClick={() => handleVerifyEvidenceForMock(goal.id)}
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                        <span>核验并补齐证据</span>
                      </button>
                    ) : null}

                    {goal.status !== 'done' ? (
                      <button
                        type="button"
                        data-testid={`goal-mark-done-${goal.id}`}
                        onClick={() => handleAttemptMarkDone(goal)}
                        aria-disabled={missing.length > 0}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          missing.length === 0
                            ? 'bg-brand text-brand-foreground hover:opacity-90'
                            : 'border border-hairline bg-control text-muted-foreground hover:bg-control-hover'
                        }`}
                      >
                        {missing.length === 0 ? (
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>标记完成</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {goal.reconcileReason ? (
                  <p className="rounded border border-hairline bg-surface-sunken px-2.5 py-1.5 text-xs text-warning">
                    未知状态提示：{goal.reconcileReason}
                  </p>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium text-muted-foreground">CompletionEvidence:</span>
                  <span
                    className={`rounded border border-hairline px-1.5 py-0.5 font-mono ${
                      goal.evidence.testsPassed ? 'text-success' : 'text-destructive'
                    }`}
                  >
                    tests:{goal.evidence.testsPassed ? 'pass' : 'pending'}
                  </span>
                  <span
                    className={`rounded border border-hairline px-1.5 py-0.5 font-mono ${
                      goal.evidence.typecheckPassed ? 'text-success' : 'text-destructive'
                    }`}
                  >
                    tsc:{goal.evidence.typecheckPassed ? 'pass' : 'pending'}
                  </span>
                  <span
                    className={`rounded border border-hairline px-1.5 py-0.5 font-mono ${
                      goal.evidence.lintPassed ? 'text-success' : 'text-destructive'
                    }`}
                  >
                    lint:{goal.evidence.lintPassed ? 'pass' : 'pending'}
                  </span>
                  <span
                    className={`rounded border border-hairline px-1.5 py-0.5 font-mono ${
                      goal.evidence.verified ? 'text-success' : 'text-warning'
                    }`}
                  >
                    verified:{String(goal.evidence.verified)}
                  </span>
                  {goal.evidence.artifactPath ? (
                    <span className="truncate font-mono text-muted-foreground">
                      {goal.evidence.artifactPath}
                    </span>
                  ) : null}
                </div>

                {gateError ? (
                  <div
                    role="alert"
                    data-testid={`goal-evidence-gate-error-${goal.id}`}
                    className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{gateError}</span>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
