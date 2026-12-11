import * as React from 'react'
import { AlertTriangleIcon, CheckIcon, CircleDashedIcon, type LucideIcon } from 'lucide-react'
import { cn } from './primitives'

/**
 * 图表原语：环、条、分布条、迷你曲线、点阵、步骤轨。
 * 颜色只走语义 token 类；每个图都带 role="img" + aria-label，数值同时以文字形式存在。
 */

export type ChartTone = 'primary' | 'success' | 'warning' | 'destructive' | 'info' | 'neutral'

const TEXT: Record<ChartTone, string> = {
  primary: 'text-primary',
  success: 'text-success',
  warning: 'text-warning',
  destructive: 'text-destructive',
  info: 'text-info',
  neutral: 'text-muted-foreground',
}
const BG: Record<ChartTone, string> = {
  primary: 'bg-primary',
  success: 'bg-chart-good',
  warning: 'bg-warning',
  destructive: 'bg-chart-bad',
  info: 'bg-info',
  neutral: 'bg-muted-foreground/60',
}
const STRIPE: Record<ChartTone, string> = {
  primary: 'bg-[repeating-linear-gradient(135deg,var(--color-primary)_0_6px,transparent_6px_12px)]',
  success: 'bg-[repeating-linear-gradient(135deg,var(--color-success)_0_6px,transparent_6px_12px)]',
  warning: 'bg-[repeating-linear-gradient(135deg,var(--color-warning)_0_6px,transparent_6px_12px)]',
  destructive: 'bg-[repeating-linear-gradient(135deg,var(--color-destructive)_0_6px,transparent_6px_12px)]',
  info: 'bg-[repeating-linear-gradient(135deg,var(--color-info)_0_6px,transparent_6px_12px)]',
  neutral: 'bg-[repeating-linear-gradient(135deg,var(--color-muted-foreground)_0_6px,transparent_6px_12px)]',
}

export function chartToneText(t: ChartTone): string {
  return TEXT[t]
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0)

/* ---------------------------------------------------------------- Ring */

const RING_SIZE = { sm: 32, md: 44, lg: 64 } as const

export function Ring({
  value,
  max = 100,
  size = 'md',
  tone = 'primary',
  warnAt = 0.8,
  dangerAt = 1,
  label,
  caption,
  ariaLabel,
  className,
}: {
  value: number
  max?: number
  size?: keyof typeof RING_SIZE
  tone?: ChartTone
  /** 比例 ≥ warnAt 变 warning；传 null 关闭自动变色 */
  warnAt?: number | null
  /** 比例 ≥ dangerAt 变 destructive */
  dangerAt?: number | null
  /** 圆心文字，默认百分比；sm 下不显示 */
  label?: React.ReactNode
  caption?: React.ReactNode
  ariaLabel?: string
  className?: string
}) {
  const px = RING_SIZE[size]
  const ratio = clamp01(value / Math.max(1, max))
  const stroke = size === 'sm' ? 4 : size === 'md' ? 5 : 6
  const r = (px - stroke) / 2
  const c = 2 * Math.PI * r
  const eff: ChartTone = dangerAt != null && ratio >= dangerAt ? 'destructive' : warnAt != null && ratio >= warnAt ? 'warning' : tone
  const text = label ?? `${value}/${max}`
  return (
    <div
      data-component="ring"
      data-semantics="factual-ratio"
      data-value={value}
      data-max={max}
      className={cn('inline-flex items-center gap-2', className)}
    >
      <div
        role="img"
        aria-label={ariaLabel ?? `${caption ?? ''} ${value}/${max}`.trim()}
        className="relative inline-flex shrink-0 items-center justify-center"
        style={{ width: px, height: px }}
      >
        <svg width={px} height={px} viewBox={`0 0 ${px} ${px}`} className="-rotate-90" aria-hidden="true">
          <circle cx={px / 2} cy={px / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-muted" />
          <circle
            cx={px / 2}
            cy={px / 2}
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            strokeLinecap="butt"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - ratio)}
            className={cn('transition-[stroke-dashoffset] duration-(--motion-base) ease-(--ease-spring) motion-reduce:transition-none', TEXT[eff])}
          />
        </svg>
        {size === 'sm' ? null : (
          <span className="absolute inset-0 flex items-center justify-center font-mono text-[10px] font-semibold tabular-nums text-foreground">
            {text}
          </span>
        )}
      </div>
      {caption ? <span className="text-xs text-muted-foreground">{caption}</span> : null}
    </div>
  )
}

/* --------------------------------------------------------------- Meter */

const METER_SLOTS = 8

export function Meter({
  value,
  max = 100,
  tone = 'primary',
  indeterminate = false,
  size = 'md',
  ariaLabel,
  className,
  testId,
}: {
  value?: number
  max?: number
  tone?: ChartTone
  /** 不知道进度：斜纹条，不做循环动画 */
  indeterminate?: boolean
  size?: 'sm' | 'md'
  ariaLabel: string
  className?: string
  testId?: string
}) {
  const ratio = clamp01((value ?? 0) / Math.max(1, max))
  const filled = ratio === 0 ? 0 : Math.max(1, Math.round(ratio * METER_SLOTS))
  return (
    <div
      role="img"
      data-component="meter"
      data-semantics={indeterminate ? 'indeterminate' : 'factual-ratio'}
      data-value={indeterminate ? undefined : (value ?? 0)}
      data-max={indeterminate ? undefined : max}
      data-testid={testId}
      aria-label={indeterminate ? `${ariaLabel}（进度未知）` : `${ariaLabel} ${value ?? 0}/${max}`}
      className={cn('w-full overflow-hidden rounded-sm bg-muted', size === 'sm' ? 'h-1.5' : 'h-2', className)}
    >
      {indeterminate ? (
        <div className={cn('h-full w-full opacity-45', STRIPE[tone])} />
      ) : (
        <div className="grid h-full w-full grid-cols-8 gap-0.5">
          {Array.from({ length: METER_SLOTS }, (_, i) => (
            <span
              key={i}
              className={cn('h-full rounded-[2px] transition-colors duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none', i < filled ? BG[tone] : 'bg-muted')}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/* ---------------------------------------------------------- SegmentBar */

export interface Segment {
  key: string
  label: string
  value: number
  tone?: ChartTone
  /** 覆盖色块背景类（如 bg-agent-waiting 这类语义状态色） */
  bgClass?: string
}

export function SegmentBar({
  segments,
  ariaLabel,
  showLegend = true,
  className,
  testId,
}: {
  segments: Segment[]
  ariaLabel: string
  showLegend?: boolean
  className?: string
  testId?: string
}) {
  const total = segments.reduce((s, x) => s + Math.max(0, x.value), 0)
  const summary = `${ariaLabel}：${segments.map((s) => `${s.label} ${s.value}`).join('，')}`
  return (
    <div className={cn('space-y-2', className)} data-testid={testId} data-component="segment-bar">
      <div role="img" aria-label={summary} className="flex h-2 w-full gap-0.5 overflow-hidden rounded-sm bg-muted">
        {total > 0
          ? segments
              .filter((s) => s.value > 0)
              .map((s) => (
                <div
                  key={s.key}
                  title={`${s.label} ${s.value}`}
                  className={cn('h-full min-w-1 first:rounded-l-sm last:rounded-r-sm transition-[flex-grow] duration-(--motion-base) ease-(--ease-spring) motion-reduce:transition-none', s.bgClass ?? BG[s.tone ?? 'neutral'])}
                  style={{ flexGrow: s.value, flexBasis: 0 }}
                />
              ))
          : null}
      </div>
      {showLegend ? (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {segments.map((s) => (
            <li key={s.key} title={`${s.label} ${s.value}`} className="inline-flex items-center gap-1">
              <span aria-hidden="true" className={cn('size-2 rounded-[2px]', s.bgClass ?? BG[s.tone ?? 'neutral'])} />
              {s.label}
              <span className="tabular-nums text-foreground">{s.value}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------ Sparkline */

export function Sparkline({
  values,
  variant = 'area',
  tone = 'primary',
  ariaLabel,
  className,
}: {
  values: number[]
  variant?: 'area' | 'line'
  tone?: ChartTone
  ariaLabel: string
  className?: string
}) {
  const W = 100
  const H = 24
  const n = values.length
  const max = Math.max(1, ...values)
  const pts = values.map((v, i) => [n <= 1 ? W / 2 : (i / (n - 1)) * W, H - 2 - (v / max) * (H - 4)] as const)
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const area = n > 1 ? `${line} L${W} ${H} L0 ${H} Z` : ''
  const last = pts[n - 1]
  return (
    <span className={cn('relative inline-block h-6 w-full min-w-10', TEXT[tone], className)}>
      <svg role="img" aria-label={ariaLabel} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
        {variant === 'area' && area ? <path d={area} fill="currentColor" className="opacity-15" /> : null}
        {line ? <path d={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" /> : null}
      </svg>
      {last ? (
        <span
          aria-hidden="true"
          className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
          style={{ left: `${last[0]}%`, top: `${(last[1] / H) * 100}%` }}
        />
      ) : null}
    </span>
  )
}

/* -------------------------------------------------------------- BarSpark */

export function BarSpark({
  values,
  tone = 'primary',
  ariaLabel,
  className,
}: {
  values: number[]
  tone?: ChartTone
  ariaLabel: string
  className?: string
}) {
  const max = Math.max(1, ...values)
  return (
    <span role="img" aria-label={ariaLabel} className={cn('flex h-5 items-end gap-px', className)}>
      {values.map((v, i) => (
        <span
          key={i}
          className={cn('min-w-px flex-1 rounded-[1px]', v === 0 ? 'bg-muted-foreground/30' : BG[tone])}
          style={{ height: v === 0 ? 2 : `${Math.max(12, (v / max) * 100)}%` }}
        />
      ))}
    </span>
  )
}

/* ----------------------------------------------------------------- Pips */

export type StepStatus = 'done' | 'active' | 'blocked' | 'pending'

const STEP_BG: Record<StepStatus, string> = {
  done: 'bg-chart-good',
  active: 'bg-agent-working',
  blocked: 'bg-chart-bad',
  pending: 'bg-foreground/15',
}
const STEP_TEXT: Record<StepStatus, string> = {
  done: 'text-success',
  active: 'text-agent-working',
  blocked: 'text-destructive',
  pending: 'text-muted-foreground',
}
const STEP_WORD: Record<StepStatus, string> = { done: '完成', active: '进行中', blocked: '受阻', pending: '待办' }

export function Pips({
  steps,
  ariaLabel,
  max = 12,
  className,
}: {
  steps: StepStatus[]
  ariaLabel: string
  max?: number
  className?: string
}) {
  const shown = steps.slice(0, max)
  const done = steps.filter((s) => s === 'done').length
  return (
    <span role="img" aria-label={`${ariaLabel} ${done}/${steps.length}`} className={cn('inline-flex items-center gap-0.5', className)}>
      {shown.map((s, i) => (
        <span key={i} className={cn('h-1.5 w-2.5 rounded-[2px]', STEP_BG[s])} />
      ))}
      {steps.length > max ? <span className="pl-1 text-[10px] tabular-nums text-muted-foreground">+{steps.length - max}</span> : null}
    </span>
  )
}

/* ------------------------------------------------------------- StepRail */

export interface RailStep {
  label: string
  status: StepStatus
}

/** 步骤轨：由真实步骤数组驱动；不对步骤数量或名称做任何假设。保持真正的有序列表（读屏逐步读出状态） */
export function StepRail({ steps, ariaLabel, className, testId }: { steps: RailStep[]; ariaLabel: string; className?: string; testId?: string }) {
  const summary = `${ariaLabel}：${steps.map((s) => `${s.label} ${STEP_WORD[s.status]}`).join('，')}`
  return (
    <ol aria-label={summary} data-testid={testId} data-component="step-rail" className={cn('flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 py-0.5', className)}>
      {steps.map((s, i) => (
        <li key={`${i}-${s.label}`} className="flex min-w-0 items-center gap-1" data-status={s.status}>
          <span
            aria-hidden="true"
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-sm font-mono text-[10px] font-semibold',
              s.status === 'pending' ? 'bg-muted text-muted-foreground' : cn(STEP_BG[s.status], 'text-card'),
            )}
          >
            {s.status === 'done' ? <CheckIcon className="size-2.5" aria-hidden="true" /> : s.status === 'blocked' ? <AlertTriangleIcon className="size-2.5" aria-hidden="true" /> : i + 1}
          </span>
          <span
            title={`${s.label} · ${STEP_WORD[s.status]}`}
            className={cn('max-w-28 truncate text-[11px]', s.status === 'active' ? 'font-semibold text-foreground' : STEP_TEXT[s.status])}
          >
            {s.label}
            <span className="sr-only"> {STEP_WORD[s.status]}</span>
          </span>
          {i < steps.length - 1 ? <span aria-hidden="true" className={cn('h-0.5 w-3 rounded-sm', s.status === 'done' ? 'bg-success/50' : 'bg-border')} /> : null}
        </li>
      ))}
    </ol>
  )
}

/* ------------------------------------------------------------ LineChart */

export interface LineSeries {
  label: string
  /** null = 这个桶没有数据：线在这里断开 */
  values: (number | null)[]
  dashed?: boolean
  /** 单色：主线前景色，次线灰 */
  muted?: boolean
}

/**
 * 折线图：多条序列、缺数据处断开、部分覆盖的点画空心。
 * 悬停（或聚焦图表后用 ←/→）显示该桶的数值；数值同时由调用方以表格形式提供。
 */
export function LineChart({
  series,
  xLabels,
  partial,
  format,
  ariaLabel,
  height = 180,
  className,
  testId,
}: {
  series: LineSeries[]
  xLabels: string[]
  /** 每个桶是否「部分测到」 */
  partial?: boolean[]
  format: (v: number) => string
  ariaLabel: string
  height?: number
  className?: string
  testId?: string
}) {
  const n = xLabels.length
  const [hover, setHover] = React.useState<number | null>(null)
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null))
  const max = niceMax(Math.max(1, ...all))
  const W = 1000
  const H = 100
  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W)
  const y = (v: number) => H - (v / max) * H
  const paths = series.map((s) => {
    let d = ''
    let pen = false
    s.values.forEach((v, i) => {
      if (v === null) return void (pen = false)
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(2)} `
      pen = true
    })
    return d.trim()
  })
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max)
  const at = (clientX: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    return Math.max(0, Math.min(n - 1, Math.round(((clientX - r.left) / Math.max(1, r.width)) * (n - 1))))
  }
  const labelEvery = Math.max(1, Math.ceil(n / 8))
  return (
    <div className={cn('flex gap-2', className)} data-testid={testId}>
      <div className="relative w-14 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground" style={{ height }} aria-hidden="true">
        {ticks.map((t) => (
          <span key={t} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - t / max) * 100}%` }}>
            {format(t)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div
          role="img"
          aria-label={ariaLabel}
          tabIndex={0}
          className="relative rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ height }}
          onMouseMove={(e) => setHover(at(e.clientX, e.currentTarget))}
          onMouseLeave={() => setHover(null)}
          onFocus={() => setHover((h) => h ?? n - 1)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            e.preventDefault()
            setHover((h) => Math.max(0, Math.min(n - 1, (h ?? n - 1) + (e.key === 'ArrowLeft' ? -1 : 1))))
          }}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
            {ticks.map((t) => (
              <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} className="stroke-grid-line" strokeWidth="1" strokeDasharray={t === 0 ? undefined : '3 5'} vectorEffect="non-scaling-stroke" />
            ))}
            {paths.map((d, i) =>
              d ? (
                <path
                  key={series[i]!.label}
                  d={d}
                  fill="none"
                  className={series[i]!.muted ? 'stroke-muted-foreground' : 'stroke-foreground'}
                  strokeWidth="1.75"
                  strokeDasharray={series[i]!.dashed ? '5 4' : undefined}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null,
            )}
            {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1="0" y2={H} className="stroke-foreground/25" strokeWidth="1" vectorEffect="non-scaling-stroke" /> : null}
          </svg>
          {series.map((s) =>
            s.values.map((v, i) =>
              v === null ? null : (
                <span
                  key={`${s.label}-${i}`}
                  aria-hidden="true"
                  data-partial={partial?.[i] ? 'true' : undefined}
                  className={cn(
                    'absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px]',
                    s.muted ? 'border-muted-foreground' : 'border-foreground',
                    partial?.[i] ? 'bg-card' : s.muted ? 'bg-muted-foreground' : 'bg-foreground',
                    hover === i ? 'scale-125' : n > 20 && !partial?.[i] ? 'opacity-0' : '',
                  )}
                  style={{ left: `${(x(i) / W) * 100}%`, top: `${(y(v) / H) * 100}%` }}
                />
              ),
            ),
          )}
          {hover !== null ? (
            <div
              role="status"
              className={cn('pointer-events-none absolute top-1 z-10 min-w-36 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-[11px] shadow-float', hover > n / 2 ? '-translate-x-[calc(100%+8px)]' : 'translate-x-2')}
              style={{ left: `${(x(hover) / W) * 100}%` }}
              data-testid={testId ? `${testId}-tip` : undefined}
            >
              <p className="font-medium text-foreground">{xLabels[hover]}</p>
              {series.map((s) => (
                <p key={s.label} className="flex justify-between gap-3 tabular-nums text-muted-foreground">
                  <span>{s.label}</span>
                  <span className="text-foreground">{s.values[hover] === null ? '没有数据' : format(s.values[hover]!)}</span>
                </p>
              ))}
              {partial?.[hover] ? <p className="text-muted-foreground">部分请求没测到</p> : null}
            </div>
          ) : null}
        </div>
        <div className="relative mt-1 h-4 text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
          {xLabels.map((l, i) =>
            i % labelEvery === 0 || i === n - 1 ? (
              <span key={i} className={cn('absolute whitespace-nowrap', i === 0 ? '' : i === n - 1 ? '-translate-x-full' : '-translate-x-1/2')} style={{ left: `${(x(i) / W) * 100}%` }}>
                {l}
              </span>
            ) : null,
          )}
        </div>
      </div>
    </div>
  )
}

/** 坐标轴上限：取 1/2/2.5/5 × 10^k 的整数倍 */
export function niceMax(v: number): number {
  if (v <= 0 || !Number.isFinite(v)) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

/* ---------------------------------------------------------- StackedBars */

/** 单色深浅区分系列；最后一档用斜纹，不靠颜色也能分 */
const STACK_FILL = ['bg-foreground/80', 'bg-foreground/45', 'bg-foreground/22', 'bg-[repeating-linear-gradient(135deg,var(--color-foreground)_0_2px,transparent_2px_5px)] opacity-60']

export function stackFill(i: number): string {
  return STACK_FILL[i % STACK_FILL.length]!
}

/** 堆叠柱：每根柱若干段，从下往上；悬停柱子看每段数值 */
export function StackedBars({
  bars,
  keys,
  xLabels,
  format,
  ariaLabel,
  height = 140,
  className,
  testId,
}: {
  bars: number[][]
  keys: string[]
  xLabels: string[]
  format: (v: number) => string
  ariaLabel: string
  height?: number
  className?: string
  testId?: string
}) {
  const max = niceMax(Math.max(1, ...bars.map((b) => b.reduce((a, c) => a + c, 0))))
  const labelEvery = Math.max(1, Math.ceil(bars.length / 8))
  return (
    <div className={className} data-testid={testId}>
      <div role="img" aria-label={ariaLabel} className="flex items-end gap-[3px] border-b border-grid-line" style={{ height }}>
        {bars.map((segs, i) => {
          const total = segs.reduce((a, c) => a + c, 0)
          return (
            <div
              key={i}
              className="group relative flex h-full min-w-0 flex-1 flex-col-reverse"
              title={`${xLabels[i]}：${keys.map((k, j) => `${k} ${format(segs[j] ?? 0)}`).join('，')}`}
              data-total={total}
            >
              <div className="flex flex-col-reverse overflow-hidden rounded-t-[3px] transition-opacity duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none group-hover:opacity-80" style={{ height: `${(total / max) * 100}%` }}>
                {segs.map((v, j) => (v > 0 ? <span key={j} className={cn('w-full shrink-0', stackFill(j))} style={{ height: `${(v / Math.max(1, total)) * 100}%` }} /> : null))}
              </div>
            </div>
          )
        })}
      </div>
      <div className="relative mt-1 h-4 text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
        {xLabels.map((l, i) =>
          i % labelEvery === 0 || i === xLabels.length - 1 ? (
            <span key={i} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((i + 0.5) / xLabels.length) * 100}%` }}>
              {l}
            </span>
          ) : null,
        )}
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground" aria-hidden="true">
        {keys.map((k, j) => (
          <li key={k} className="flex items-center gap-1.5">
            <span className={cn('size-2.5 rounded-[2px]', stackFill(j))} />
            {k}
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ----------------------------------------------------------- HealthMark */

export type HealthTone = 'ok' | 'warn' | 'crit' | 'neutral'
const HEALTH_WORD: Record<HealthTone, string> = { ok: '正常', warn: '偏慢', crit: '出错多', neutral: '没测到' }

/** 健康标记：每种状态形状不同（实心点 / 带点圆环 / 叉 / 虚线圈），不靠颜色也能分 */
export function HealthMark({ tone, label = HEALTH_WORD[tone], className }: { tone: HealthTone; label?: string; className?: string }) {
  const color = tone === 'ok' ? 'text-success' : tone === 'warn' ? 'text-warning' : tone === 'crit' ? 'text-destructive' : 'text-muted-foreground'
  return (
    <svg viewBox="0 0 12 12" role="img" aria-label={label} data-health={tone} className={cn('size-3 shrink-0', color, className)}>
      {tone === 'ok' ? <circle cx="6" cy="6" r="4" fill="currentColor" /> : null}
      {tone === 'warn' ? (
        <>
          <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="6" cy="6" r="1.6" fill="currentColor" />
        </>
      ) : null}
      {tone === 'crit' ? <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /> : null}
      {tone === 'neutral' ? <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.25" strokeDasharray="2 1.6" /> : null}
    </svg>
  )
}

/* ------------------------------------------------------- UnreportedValue */

/** 未上报 / 缺失值：灰字 + 虚线圈符号双编码；不填 0，也不用告警色把「不知道」渲染成「出事了」 */
export function UnreportedValue({ children = '未上报', className }: { children?: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-muted-foreground', className)} data-unreported="true">
      <CircleDashedIcon className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </span>
  )
}

/* ------------------------------------------------------------- CountBars */

export interface CountBar {
  key: string
  label: string
  /** 图标 + 文字双编码；状态行建议配不同形状的图标 */
  icon?: LucideIcon
  iconClassName?: string
  /** null = 未上报：不画条，不按 0 画 */
  value: number | null
  /** 强调行用系统蓝，其余灰阶 */
  emphasis?: boolean
  title?: string
}

/**
 * 绝对值横条图：所有行共用一个刻度（niceMax），条尾写数值，底部 0 / 中 / 顶 三个刻度。
 * 不是百分比进度条：条长只表达行与行之间的大小关系，数值始终以文字给出。
 */
export function CountBars({
  rows,
  ariaLabel,
  unit,
  className,
  testId,
  labelWidth = '6.5rem',
}: {
  rows: readonly CountBar[]
  ariaLabel: string
  unit?: string
  className?: string
  testId?: string
  labelWidth?: string
}) {
  const known = rows.map((r) => r.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const max = niceMax(Math.max(0, ...known))
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`
  return (
    <div
      role="img"
      aria-label={`${ariaLabel}：${rows.map((r) => `${r.label} ${typeof r.value === 'number' ? `${r.value}${unit ?? ''}` : '未上报'}`).join('；')}`}
      className={cn('grid items-center gap-x-3 gap-y-1.5 text-xs', className)}
      style={{ gridTemplateColumns: `${labelWidth} minmax(0,1fr) 3.5rem` }}
      data-testid={testId}
    >
      {rows.map(({ key, label, icon: Icon, iconClassName, value, emphasis, title }) => {
        const has = typeof value === 'number' && Number.isFinite(value)
        return (
          <React.Fragment key={key}>
            <span className={cn('inline-flex min-w-0 items-center gap-1.5', emphasis ? 'font-medium text-foreground' : 'text-muted-foreground')} title={title ?? label}>
              {Icon ? <Icon className={cn('size-3.5 shrink-0', iconClassName)} aria-hidden="true" /> : null}
              <span className="truncate">{label}</span>
            </span>
            <span className="relative h-3 min-w-0" aria-hidden="true">
              <span className="absolute inset-y-0 left-0 border-l border-border" />
              {has && value > 0 ? (
                <span
                  data-bar={key}
                  className={cn('absolute inset-y-0 left-0 rounded-r-[3px]', emphasis ? 'bg-brand' : 'bg-muted-foreground/30')}
                  style={{ width: pct(value) }}
                />
              ) : null}
            </span>
            <span className={cn('text-right tabular-nums', has ? (emphasis ? 'font-semibold text-foreground' : 'text-foreground') : '')} data-count={has ? value : undefined}>
              {has ? value.toLocaleString() : <UnreportedValue className="justify-end text-[11px]" />}
            </span>
          </React.Fragment>
        )
      })}
      <span />
      <span className="flex justify-between text-[10px] tabular-nums text-muted-foreground" aria-hidden="true">
        <span>0</span>
        {/* 计数没有半个：中刻度不是整数就留空 */}
        <span>{Number.isInteger(max / 2) ? (max / 2).toLocaleString() : ''}</span>
        <span>{max.toLocaleString()}</span>
      </span>
      <span />
    </div>
  )
}
