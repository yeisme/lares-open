export type ProgressRingTone = 'brand' | 'success' | 'warning' | 'destructive'

export interface ProgressRingProps {
  value: number | null
  size?: number
  strokeWidth?: number
  label?: string
  showValue?: boolean
  tone?: ProgressRingTone
  className?: string
}

const STROKE_TONE_CLASS: Record<ProgressRingTone, string> = {
  brand: 'stroke-brand',
  success: 'stroke-success',
  warning: 'stroke-warning',
  destructive: 'stroke-destructive',
}

export function ProgressRing({
  value,
  size = 48,
  strokeWidth = 4,
  label = '进度',
  showValue = true,
  tone = 'brand',
  className = '',
}: ProgressRingProps) {
  const isUnknown = value === null || Number.isNaN(value)
  const clamped = isUnknown ? 0 : Math.min(100, Math.max(0, value))
  const radius = Math.max(1, (size - strokeWidth) / 2)
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={isUnknown ? undefined : Math.round(clamped)}
      aria-valuetext={isUnknown ? '未知' : `${Math.round(clamped)}%`}
      data-testid="kit-progress-ring"
      data-unknown={isUnknown ? 'true' : 'false'}
      className={`relative inline-flex items-center justify-center ${className}`}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeDasharray={isUnknown ? '4 4' : undefined}
          className={isUnknown ? 'stroke-muted-foreground/50' : 'stroke-muted'}
        />
        {!isUnknown ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className={`${STROKE_TONE_CLASS[tone]} motion-safe:transition-[stroke-dashoffset] motion-safe:duration-200 motion-reduce:transition-none`}
          />
        ) : null}
      </svg>
      {showValue ? (
        <span className="absolute font-mono text-[11px] font-semibold tabular-nums text-foreground">
          {isUnknown ? '--' : `${Math.round(clamped)}%`}
        </span>
      ) : null}
    </div>
  )
}
