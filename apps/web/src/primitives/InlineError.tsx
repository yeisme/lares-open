import type { ApiErrorView } from '../app/api-transport'

export interface InlineErrorProps {
  error: ApiErrorView
  onAction?: () => void
  actionLabel?: string
  className?: string
}

export function InlineError({
  error,
  onAction,
  actionLabel = '重试',
  className = '',
}: InlineErrorProps) {
  return (
    <div
      role="alert"
      data-testid="inline-error"
      className={`flex flex-col gap-1.5 rounded-md border border-destructive/40 bg-surface-raised px-3.5 py-2.5 text-xs ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-destructive">
          × {error.message}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {error.status} · {error.code}
        </span>
      </div>
      <p className="text-muted-foreground">{error.recovery}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <span className="font-mono text-[11px] text-muted-foreground">
          correlation_id: {error.correlation_id}
        </span>
        {onAction ? (
          <button
            type="button"
            onClick={onAction}
            className="rounded-md bg-control px-2 py-0.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    </div>
  )
}
