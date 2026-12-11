export interface DiffStatBarProps {
  insertions: number | null
  deletions: number | null
  segments?: number
  showNumbers?: boolean
  className?: string
}

export function DiffStatBar({
  insertions,
  deletions,
  segments = 5,
  showNumbers = true,
  className = '',
}: DiffStatBarProps) {
  if (insertions === null || deletions === null) {
    return (
      <div
        data-testid="kit-diff-stat-bar"
        aria-label="变更统计未知"
        className={`inline-flex items-center gap-2 text-xs text-muted-foreground ${className}`}
      >
        <span className="font-mono text-[11px]">--</span>
        <span className="inline-flex gap-0.5" aria-hidden="true">
          {Array.from({ length: segments }).map((_, index) => (
            <span key={index} className="h-2 w-2 rounded-xs bg-muted" />
          ))}
        </span>
      </div>
    )
  }

  const safeIns = Math.max(0, insertions)
  const safeDel = Math.max(0, deletions)
  const total = safeIns + safeDel
  const greenCount =
    total === 0 ? 0 : Math.round((safeIns / total) * segments)
  const redCount =
    total === 0 ? 0 : Math.min(segments - greenCount, Math.max(safeDel > 0 ? 1 : 0, segments - greenCount))

  return (
    <div
      data-testid="kit-diff-stat-bar"
      aria-label={`+${safeIns} 行新增, -${safeDel} 行删除`}
      className={`inline-flex items-center gap-2 text-xs ${className}`}
    >
      {showNumbers ? (
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium tabular-nums">
          <span className="text-success">+{safeIns}</span>
          <span className="text-destructive">-{safeDel}</span>
        </span>
      ) : null}
      <span className="inline-flex gap-0.5" aria-hidden="true">
        {Array.from({ length: segments }).map((_, index) => {
          const toneClass =
            index < greenCount
              ? 'bg-success'
              : index < greenCount + redCount
                ? 'bg-destructive'
                : 'bg-muted'
          return <span key={index} className={`h-2 w-2 rounded-xs ${toneClass}`} />
        })}
      </span>
    </div>
  )
}
