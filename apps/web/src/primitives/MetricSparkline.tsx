import { useId } from 'react'

export type SparkPolarity = 'lower_is_better' | 'higher_is_better'
export type ProgressTone = 'auto' | 'brand' | 'success' | 'warning' | 'destructive'

export interface MetricSparklineProps {
  /** `null` marks an unmeasured sample: it is drawn as a gap, never flattened to zero. */
  values: readonly (number | null)[]
  /** Headline value, e.g. `412ms`. */
  value?: string
  /** Percent change versus the previous period, e.g. `-12.5`. */
  delta?: number | null
  polarity?: SparkPolarity
  /** Accessible description of the series. */
  label: string
  /** Number of segments in the progress bar; omit to hide the bar. */
  segments?: number
  /** 0..1 fill ratio, or `null` when the ratio is unknown. */
  progress?: number | null
  progressLabel?: string
  progressTone?: ProgressTone
  className?: string
  testId?: string
}

interface Point {
  x: number
  y: number
}

const VIEW_WIDTH = 120
const VIEW_HEIGHT = 32
const PADDING = 2

/** Splits a series with gaps into contiguous point runs. */
function toSegments(values: readonly (number | null)[]): { points: Point[]; area: string | null }[] {
  const present = values.filter((value): value is number => value !== null)
  if (present.length === 0) return []
  const min = Math.min(...present)
  const max = Math.max(...present)
  const count = values.length
  const plotWidth = VIEW_WIDTH - PADDING * 2
  const plotHeight = VIEW_HEIGHT - PADDING * 2
  const xAt = (index: number) => (count > 1 ? PADDING + (index / (count - 1)) * plotWidth : VIEW_WIDTH / 2)
  const yAt = (value: number) =>
    max === min ? VIEW_HEIGHT / 2 : PADDING + (1 - (value - min) / (max - min)) * plotHeight

  const runs: Point[][] = []
  let current: Point[] = []
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) runs.push(current)
      current = []
      return
    }
    current.push({ x: xAt(index), y: yAt(value) })
  })
  if (current.length > 0) runs.push(current)

  return runs.map((points) => ({
    points,
    area:
      points.length > 1
        ? `${points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')} L${points[points.length - 1].x.toFixed(2)},${VIEW_HEIGHT} L${points[0].x.toFixed(2)},${VIEW_HEIGHT} Z`
        : null,
  }))
}

function formatDelta(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : ''
  return `${sign}${Math.abs(delta).toFixed(1)}%`
}

type ResolvedTone = Exclude<ProgressTone, 'auto'>

function resolveProgressTone(ratio: number, tone: ProgressTone): ResolvedTone {
  if (tone !== 'auto') return tone
  if (ratio >= 0.9) return 'destructive'
  if (ratio >= 0.7) return 'warning'
  return 'brand'
}

const FILL_CLASS: Record<ResolvedTone, string> = {
  brand: 'bg-brand',
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
}

/**
 * Native SVG sparkline in a deliberately low-contrast ink, with an optional headline value,
 * trend badge and segmented progress bar. Unknown samples stay gaps; unknown progress is labelled, not zeroed.
 */
export function MetricSparkline({
  values,
  value,
  delta = null,
  polarity = 'lower_is_better',
  label,
  segments,
  progress = null,
  progressLabel,
  progressTone = 'auto',
  className = '',
  testId = 'metric-sparkline',
}: MetricSparklineProps) {
  const reactId = useId()
  const runs = toSegments(values)
  const lastRun = runs[runs.length - 1]
  const lastPoint = lastRun?.points[lastRun.points.length - 1]
  const measured = values.filter((value): value is number => value !== null)

  const showDelta = delta !== null
  const improving = polarity === 'lower_is_better' ? (delta ?? 0) < 0 : (delta ?? 0) > 0
  const deltaClass =
    !showDelta || delta === 0
      ? 'text-muted-foreground'
      : improving
        ? 'text-success'
        : 'text-destructive'

  const hasBar = typeof segments === 'number' && segments > 0
  const ratio = progress === null ? null : Math.min(1, Math.max(0, progress))
  const filled = ratio === null ? 0 : Math.round(ratio * (segments ?? 0))
  const fillClass = ratio === null ? '' : FILL_CLASS[resolveProgressTone(ratio, progressTone)]
  const barLabel = progressLabel ?? `${label}进度`

  return (
    <div data-testid={testId} className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      {value || showDelta ? (
        <div className="flex items-baseline justify-between gap-2">
          {value ? <span className="font-mono text-sm font-semibold text-foreground">{value}</span> : <span />}
          {showDelta ? (
            <span
              data-testid={`${testId}-delta`}
              data-direction={delta !== null && delta !== 0 ? (improving ? 'good' : 'bad') : 'flat'}
              className={`inline-flex items-center gap-1 font-mono text-[11px] ${deltaClass}`}
            >
              <span aria-hidden="true">{delta !== null && delta > 0 ? '▲' : delta !== null && delta < 0 ? '▼' : '→'}</span>
              {delta !== null ? formatDelta(delta) : ''}
            </span>
          ) : null}
        </div>
      ) : null}

      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        data-testid={`${testId}-svg`}
        data-samples={measured.length}
        className="h-8 w-full text-muted-foreground"
        focusable="false"
      >
        {runs.map((run, index) => (
          <g key={`${reactId}-${index}`}>
            {run.area ? <path d={run.area} className="fill-current opacity-10" /> : null}
            {run.points.length > 1 ? (
              <polyline
                points={run.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            ) : (
              <polyline
                points={`${run.points[0].x.toFixed(2)},${run.points[0].y.toFixed(2)} ${run.points[0].x.toFixed(2)},${run.points[0].y.toFixed(2)}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>
        ))}
        {lastPoint ? (
          <polyline
            data-testid={`${testId}-last-point`}
            points={`${lastPoint.x.toFixed(2)},${lastPoint.y.toFixed(2)} ${lastPoint.x.toFixed(2)},${lastPoint.y.toFixed(2)}`}
            fill="none"
            stroke="currentColor"
            strokeWidth={3.5}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            className="text-foreground"
          />
        ) : null}
      </svg>

      {hasBar ? (
        <div
          data-testid={`${testId}-bar`}
          data-state={ratio === null ? 'unknown' : 'measured'}
          role={ratio === null ? 'img' : 'progressbar'}
          aria-label={ratio === null ? `${barLabel}：未知` : barLabel}
          aria-valuenow={ratio === null ? undefined : Math.round(ratio * 100)}
          aria-valuemin={ratio === null ? undefined : 0}
          aria-valuemax={ratio === null ? undefined : 100}
          className="flex items-center gap-1.5"
        >
          <span className="flex flex-1 gap-0.5" aria-hidden="true">
            {Array.from({ length: segments }, (_, index) => (
              <span
                key={index}
                className={`h-1 flex-1 rounded-sm ${index < filled ? fillClass : 'bg-control'}`}
              />
            ))}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            {ratio === null ? '未知' : `${Math.round(ratio * 100)}%`}
          </span>
        </div>
      ) : null}
    </div>
  )
}
