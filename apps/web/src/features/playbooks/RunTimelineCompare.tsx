import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { EmptyLiveState, StatusPill, type SemanticStatus } from '../../primitives'
import {
  MOCK_RUN_COMPARISONS,
  isPlaybookMockMode,
  type RunComparisonRecord,
  type RunStepSnapshot,
} from './playbooks-mock-data'

export interface RunTimelineCompareProps {
  mockMode?: boolean
  queryOverride?: string
  runs?: RunComparisonRecord[]
  className?: string
}

const STEP_TO_SEMANTIC: Record<RunStepSnapshot['status'], SemanticStatus> = {
  done: 'done',
  failed: 'failed',
  blocked: 'needs_you',
  unknown: 'unknown',
}

function formatSignedDelta(delta: number, unit: string): string {
  const sign = delta > 0 ? '+' : ''
  return `${sign}${delta.toLocaleString('en-US')} ${unit}`
}

export function RunTimelineCompare({
  mockMode,
  queryOverride,
  runs,
  className = '',
}: RunTimelineCompareProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const items = runs ?? (isMock ? MOCK_RUN_COMPARISONS : [])

  const [runAId, setRunAId] = useState(items[0]?.runId ?? '')
  const [runBId, setRunBId] = useState(items[1]?.runId ?? items[0]?.runId ?? '')

  if (!isMock && !runs) {
    return (
      <EmptyLiveState
        title="运行时间线对比（Live Mode 未连接）"
        description="Fail-Closed：未连接历史运行记录存储，绝不捏造对比数据；追加 ?mode=mock 可预览双次运行差异。"
        className={className}
      />
    )
  }

  const runA = items.find((r) => r.runId === runAId) ?? items[0]
  const runB = items.find((r) => r.runId === runBId) ?? items[1] ?? items[0]

  if (!runA || !runB) {
    return (
      <EmptyLiveState
        title="暂无可对比的运行记录"
        description="需要至少两条运行记录才能执行并排差异对比。"
        className={className}
      />
    )
  }

  const durationDelta = runB.totalDurationMs - runA.totalDurationMs
  const tokenDelta = runB.totalTokens - runA.totalTokens

  return (
    <section
      data-testid="run-timeline-compare"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ArrowLeftRight className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              运行时间线并排对比
            </h2>
            <p className="text-xs text-muted-foreground">
              展示步骤状态变化、耗时增量与 Token 消耗增量（tabular-nums）。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="选择基准运行 A"
            data-testid="compare-run-a"
            value={runA.runId}
            onChange={(e) => setRunAId(e.target.value)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {items.map((r) => (
              <option key={r.runId} value={r.runId}>
                {r.label}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground">vs</span>
          <select
            aria-label="选择对比运行 B"
            data-testid="compare-run-b"
            value={runB.runId}
            onChange={(e) => setRunBId(e.target.value)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {items.map((r) => (
              <option key={r.runId} value={r.runId}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex items-center justify-between rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs">
          <span className="text-muted-foreground">总耗时增量 (B - A)</span>
          <span
            data-testid="compare-total-duration-delta"
            className={`font-mono font-semibold tabular-nums ${
              durationDelta <= 0 ? 'text-success' : 'text-warning'
            }`}
          >
            {formatSignedDelta(durationDelta, 'ms')}
          </span>
        </div>

        <div className="flex items-center justify-between rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs">
          <span className="text-muted-foreground">Token 消耗增量 (B - A)</span>
          <span
            data-testid="compare-total-token-delta"
            className={`font-mono font-semibold tabular-nums ${
              tokenDelta <= 0 ? 'text-success' : 'text-warning'
            }`}
          >
            {formatSignedDelta(tokenDelta, 'tok')}
          </span>
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-hairline">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="border-b border-hairline bg-surface-sunken text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">步骤</th>
              <th className="px-3 py-2 font-medium">Run A 状态</th>
              <th className="px-3 py-2 font-medium">Run B 状态</th>
              <th className="px-3 py-2 text-right font-medium">耗时增量</th>
              <th className="px-3 py-2 text-right font-medium">Token 增量</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline bg-card">
            {runA.steps.map((stepA, idx) => {
              const stepB = runB.steps[idx] ?? stepA
              const dDelta = stepB.durationMs - stepA.durationMs
              const tDelta = stepB.tokens - stepA.tokens
              const statusChanged = stepA.status !== stepB.status
              return (
                <tr key={stepA.stepId} data-testid={`compare-step-${stepA.stepId}`}>
                  <td className="px-3 py-2 font-medium text-foreground">
                    {stepA.label}
                    {statusChanged ? (
                      <span className="ml-2 rounded border border-brand/30 bg-brand-soft px-1.5 py-0.5 font-mono text-xs text-brand">
                        diff
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill status={STEP_TO_SEMANTIC[stepA.status]} label={stepA.status} />
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill status={STEP_TO_SEMANTIC[stepB.status]} label={stepB.status} />
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-foreground">
                    {formatSignedDelta(dDelta, 'ms')}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-foreground">
                    {formatSignedDelta(tDelta, 'tok')}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
