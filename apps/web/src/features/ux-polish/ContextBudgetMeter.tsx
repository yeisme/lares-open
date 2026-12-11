import { useState } from 'react'
import { Cpu, HelpCircle, Minimize, X } from 'lucide-react'

export interface ContextBudgetState {
  status: 'known' | 'unknown'
  limitTokens: number | null
  systemTokens: number
  historyTokens: number
  toolOutputTokens: number
}

export interface ContextBudgetMeterProps {
  budget?: ContextBudgetState
  onCompact?: () => void
  className?: string
}

const DEFAULT_UNKNOWN_BUDGET: ContextBudgetState = {
  status: 'unknown',
  limitTokens: null,
  systemTokens: 0,
  historyTokens: 0,
  toolOutputTokens: 0,
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`
  }
  return String(tokens)
}

export function ContextBudgetMeter({
  budget = DEFAULT_UNKNOWN_BUDGET,
  onCompact,
  className = '',
}: ContextBudgetMeterProps) {
  const [open, setOpen] = useState(false)

  const isUnknown = budget.status === 'unknown' || budget.limitTokens === null || budget.limitTokens <= 0
  const usedTokens = budget.systemTokens + budget.historyTokens + budget.toolOutputTokens
  const limit = budget.limitTokens ?? 0
  const remainingTokens = Math.max(0, limit - usedTokens)
  const usedPct = isUnknown ? null : Math.min(100, Math.round((usedTokens / limit) * 100))

  const pctColor =
    usedPct === null
      ? 'text-muted-foreground'
      : usedPct >= 85
        ? 'text-destructive'
        : usedPct >= 65
          ? 'text-warning'
          : 'text-foreground'

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="上下文 Token 预算"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Cpu className="h-3.5 w-3.5 text-muted-foreground" />
        {isUnknown ? (
          <span className="font-mono text-[11px] text-muted-foreground">上下文未知</span>
        ) : (
          <span className={`font-mono text-[11px] tabular-nums ${pctColor}`}>{usedPct}%</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="上下文 Token 预算详情"
          className="absolute right-0 bottom-9 z-50 w-72 rounded-lg border border-hairline bg-card p-3 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2 flex items-center justify-between border-b border-hairline pb-2">
            <span className="text-xs font-semibold text-foreground">上下文预算</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="关闭上下文预算"
              className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {isUnknown ? (
            <div className="mb-3 flex items-start gap-2 rounded-md border border-hairline bg-surface-sunken p-2.5 text-xs text-muted-foreground">
              <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <div className="font-medium text-foreground">状态未知（未知不归零）</div>
                <div className="mt-0.5 text-[11px]">
                  尚未收到控制面上下文计量快照，等待对账中。
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-2 flex items-baseline justify-between font-mono text-xs tabular-nums">
                <span className="text-foreground">
                  {formatCompactTokens(usedTokens)} / {formatCompactTokens(limit)}
                </span>
                <span className={pctColor}>{usedPct}% 已用</span>
              </div>

              <div
                aria-label="Token 占用分段条"
                className="mb-3 flex h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
              >
                <div
                  style={{ width: `${(budget.systemTokens / limit) * 100}%` }}
                  className="bg-info"
                  title={`系统指令: ${budget.systemTokens}`}
                />
                <div
                  style={{ width: `${(budget.historyTokens / limit) * 100}%` }}
                  className="bg-brand"
                  title={`历史消息: ${budget.historyTokens}`}
                />
                <div
                  style={{ width: `${(budget.toolOutputTokens / limit) * 100}%` }}
                  className="bg-warning"
                  title={`工具输出: ${budget.toolOutputTokens}`}
                />
              </div>

              <dl className="mb-3 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-2 w-2 rounded-full bg-info" />
                    <span>系统指令</span>
                  </dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatCompactTokens(budget.systemTokens)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-2 w-2 rounded-full bg-brand" />
                    <span>历史消息</span>
                  </dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatCompactTokens(budget.historyTokens)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="h-2 w-2 rounded-full bg-warning" />
                    <span>工具输出</span>
                  </dt>
                  <dd className="font-mono text-foreground tabular-nums">
                    {formatCompactTokens(budget.toolOutputTokens)}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-t border-hairline pt-1.5">
                  <dt className="text-muted-foreground">剩余可用</dt>
                  <dd className="font-mono text-success tabular-nums">
                    {formatCompactTokens(remainingTokens)}
                  </dd>
                </div>
              </dl>
            </>
          )}

          <button
            type="button"
            onClick={() => onCompact?.()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-hairline bg-surface-raised px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Minimize className="h-3.5 w-3.5 text-muted-foreground" />
            <span>执行 /compact 压缩上下文</span>
          </button>
        </div>
      )}
    </div>
  )
}
