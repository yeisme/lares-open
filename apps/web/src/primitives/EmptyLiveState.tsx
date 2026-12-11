import { RefreshCw, Unplug } from 'lucide-react'
import type { ApiErrorView } from '../app/api-transport'
import { StatusPill } from './StatusPill'
import { InlineError } from './InlineError'

export interface EmptyLiveStateProps {
  title: string
  description: string
  error?: ApiErrorView | null
  reconcileReason?: string | null
  onRetry?: () => void
  className?: string
}

export function EmptyLiveState({
  title,
  description,
  error,
  reconcileReason,
  onRetry,
  className = '',
}: EmptyLiveStateProps) {
  const isReconcile = Boolean(reconcileReason)
  const isUnavailable = Boolean(error) && !isReconcile

  return (
    <section
      data-testid="empty-live-state"
      className={`mx-auto flex w-full max-w-xl flex-col gap-4 rounded-lg border border-hairline bg-card p-6 shadow-hud-float ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-surface-raised text-muted-foreground">
            <Unplug className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-foreground">{title}</h2>
            <p className="mt-0.5 text-meta text-muted-foreground">{description}</p>
          </div>
        </div>
        <StatusPill
          status={isReconcile ? 'needs_you' : isUnavailable ? 'failed' : 'unknown'}
          label={isReconcile ? '需要重新对账' : isUnavailable ? '控制面不可用' : '暂无实时数据'}
        />
      </div>

      {reconcileReason ? (
        <p className="rounded-md border border-hairline bg-surface-raised px-3 py-2 font-mono text-xs text-warning">
          对账原因：{reconcileReason}（Fail-Closed：未自动重试任何副作用命令）
        </p>
      ) : null}

      {error ? <InlineError error={error} /> : null}

      {onRetry ? (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onRetry}
            data-testid="retry-live-bootstrap"
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isReconcile ? '显式重新对账' : '重新连接控制面'}</span>
          </button>
        </div>
      ) : null}
    </section>
  )
}
