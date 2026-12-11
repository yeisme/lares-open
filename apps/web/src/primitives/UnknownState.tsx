import { StatusPill } from './StatusPill'

export interface UnknownStateProps {
  label?: string
  detail?: string
  onReconcile?: () => void
  className?: string
}

export function UnknownState({
  label = '未知',
  detail,
  onReconcile,
  className = '',
}: UnknownStateProps) {
  return (
    <div
      data-testid="unknown-state"
      className={`inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground ${className}`}
    >
      <StatusPill status="unknown" label={label} />
      {detail ? <span>{detail}</span> : null}
      {onReconcile ? (
        <button
          type="button"
          onClick={onReconcile}
          className="rounded-md bg-control px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          重新对账
        </button>
      ) : null}
    </div>
  )
}
