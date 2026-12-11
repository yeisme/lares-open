import * as React from 'react'
import { MaximizeIcon, MinusIcon, PlusIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, cn } from './primitives'
import { GlassPill, Keycap } from './hud'
import { TeamSwatch, monitorStateMeta, type MonitorState } from './monitor'

/**
 * 统一时间轴与画布原语：监控室时间线、Run 回放、关系图、白板共用同一套刻度字体、
 * 32px 泳道、8px 块圆角、点阵背景与缩放控件。
 */

const NICE_STEPS_MS = [
  1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000, 7_200_000, 10_800_000, 21_600_000, 43_200_000,
  86_400_000,
]

/** 在 [start,end] 内生成「整」刻度（按本地时区对齐）；最多约 targetCount 个，至少覆盖到 2 个以内时返回空数组。 */
export function timeTicks(start: number, end: number, targetCount = 5): number[] {
  const span = end - start
  if (!(span > 0) || targetCount < 1) return []
  const raw = span / targetCount
  const step = NICE_STEPS_MS.find((s) => s >= raw) ?? NICE_STEPS_MS[NICE_STEPS_MS.length - 1]!
  const offset = new Date(start).getTimezoneOffset() * 60_000
  const first = Math.ceil((start - offset) / step) * step + offset
  const out: number[] = []
  for (let t = first; t <= end; t += step) out.push(t)
  return out
}

export const clockLabel = (ms: number, withSeconds = false) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}${withSeconds ? `:${p(d.getSeconds())}` : ''}`
}

export const LANE_LABEL_WIDTH = 180
const frac = (t: number, start: number, end: number) => Math.min(1, Math.max(0, (t - start) / Math.max(1, end - start)))
const pct = (t: number, start: number, end: number) => `${(frac(t, start, end) * 100).toFixed(3)}%`

/** 时间刻度行：吸顶；刻度字体全站统一 */
export function TimeAxis({
  start,
  end,
  targetCount = 6,
  labelWidth = LANE_LABEL_WIDTH,
  label = '',
  className,
  testId,
}: {
  start: number
  end: number
  targetCount?: number
  labelWidth?: number
  label?: React.ReactNode
  className?: string
  testId?: string
}) {
  const ticks = timeTicks(start, end, targetCount)
  const sec = ticks.length > 1 && ticks[1]! - ticks[0]! < 60_000
  return (
    <div
      className={cn('sticky top-0 z-10 grid border-b border-hairline bg-card text-[11px] tabular-nums text-muted-foreground', className)}
      style={{ gridTemplateColumns: `${labelWidth}px 1fr` }}
      data-testid={testId}
    >
      <span className="sticky left-0 z-10 flex h-7 items-center bg-card px-3">{label}</span>
      <div className="relative h-7">
        {ticks.map((t) => (
          <span key={t} className="absolute top-1.5 -translate-x-1/2" style={{ left: pct(t, start, end) }}>
            {clockLabel(t, sec)}
          </span>
        ))}
      </div>
    </div>
  )
}

/** 现在线：放进 relative 的轨道区里 */
export function NowLine({ at, start, end, className }: { at: number; start: number; end: number; className?: string }) {
  if (at < start || at > end) return null
  return (
    <span
      className={cn('pointer-events-none absolute inset-y-0 z-[1] w-px bg-primary/70', className)}
      style={{ left: pct(at, start, end) }}
      data-testid="now-line"
      aria-hidden="true"
    />
  )
}

/** 泳道：左侧标签列（吸左）+ 右侧轨道；轨道内放 TimeBlock */
export function TimeLane({
  start,
  end,
  label,
  sublabel,
  teamIndex,
  selected,
  onSelect,
  labelWidth = LANE_LABEL_WIDTH,
  targetCount = 6,
  children,
  testId,
  className,
}: {
  start: number
  end: number
  label: React.ReactNode
  sublabel?: React.ReactNode
  teamIndex?: number
  selected?: boolean
  onSelect?: () => void
  labelWidth?: number
  targetCount?: number
  children?: React.ReactNode
  testId?: string
  className?: string
}) {
  const ticks = timeTicks(start, end, targetCount)
  const Label = onSelect ? 'button' : 'div'
  return (
    <div
      className={cn('grid border-b border-hairline last:border-b-0', selected && 'bg-selected', className)}
      style={{ gridTemplateColumns: `${labelWidth}px 1fr` }}
      data-testid={testId}
    >
      <Label
        {...(onSelect ? { type: 'button' as const, onClick: onSelect } : {})}
        className={cn(
          'sticky left-0 z-[2] flex min-h-10 min-w-0 items-center gap-2 bg-card px-3 py-1 text-left',
          selected && 'bg-selected',
          onSelect && cn('cursor-pointer', FOCUS_RING),
        )}
      >
        {teamIndex !== undefined ? <TeamSwatch index={teamIndex} /> : null}
        <span className="min-w-0">
          <span className="block truncate text-xs font-medium text-foreground">{label}</span>
          {sublabel ? <span className="block truncate text-[11px] text-muted-foreground">{sublabel}</span> : null}
        </span>
      </Label>
      <div className="relative min-h-10">
        {ticks.map((t) => (
          <span key={t} className="absolute inset-y-0 w-px bg-grid-line" style={{ left: pct(t, start, end) }} aria-hidden="true" />
        ))}
        {children}
      </div>
    </div>
  )
}

/** 轨道上的时间块：8px 圆角，32px 泳道内居中；state 用 agent 语义色，'history' 表示窗口前无依据的虚线段 */
export function TimeBlock({
  start,
  end,
  rangeStart,
  rangeEnd,
  state,
  title,
  className,
  children,
  ...rest
}: {
  start: number
  end: number
  rangeStart: number
  rangeEnd: number
  state?: MonitorState | 'history'
  title?: string
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
  const meta = state && state !== 'history' ? monitorStateMeta(state) : null
  const left = frac(start, rangeStart, rangeEnd) * 100
  const right = frac(end, rangeStart, rangeEnd) * 100
  return (
    <span
      className={cn(
        'absolute top-1/2 flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-lg border px-1 text-[11px]',
        meta ? cn(meta.bg, meta.border, meta.text) : 'border-dashed border-border bg-muted/40 text-muted-foreground',
        className,
      )}
      style={{ left: `${left.toFixed(3)}%`, width: `max(4px, ${Math.max(0, right - left).toFixed(3)}%)` }}
      title={title ?? (meta ? meta.label : '窗口内无更早事件')}
      {...rest}
    >
      {children}
    </span>
  )
}

/** 画布背景：点阵；内容自己定位 */
export function CanvasGrid({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('bg-dots relative overflow-hidden rounded-lg border border-hairline', className)} {...props} />
}

/** 缩放控件：− / % / + / 适应 / 复位；testid 为 `${testIdPrefix}-zoom-{out,in,level,fit,reset}` */
export function CanvasControls({
  zoom,
  onZoomIn,
  onZoomOut,
  onFit,
  onReset,
  testIdPrefix,
  className,
}: {
  zoom: number
  onZoomIn: () => void
  onZoomOut: () => void
  onFit?: () => void
  onReset?: () => void
  testIdPrefix: string
  className?: string
}) {
  const id = (s: string) => `${testIdPrefix}-zoom-${s}`
  return (
    <GlassPill className={cn('w-fit', className)} role="group" aria-label="缩放">
      <Keycap size="icon" tone="ghost" aria-label="缩小" onClick={onZoomOut} data-testid={id('out')}>
        <MinusIcon className="h-4 w-4" aria-hidden="true" />
      </Keycap>
      <button
        type="button"
        onClick={onReset}
        disabled={!onReset}
        title="复位到 100%"
        data-testid={id('level')}
        className={cn('min-w-[3rem] cursor-pointer rounded-sm px-1 text-center text-[11px] font-medium tabular-nums text-muted-foreground hover:text-foreground', FOCUS_RING, DISABLED_STATE)}
      >
        {Math.round(zoom * 100)}%
      </button>
      <Keycap size="icon" tone="ghost" aria-label="放大" onClick={onZoomIn} data-testid={id('in')}>
        <PlusIcon className="h-4 w-4" aria-hidden="true" />
      </Keycap>
      {onFit ? (
        <Keycap size="icon" tone="ghost" aria-label="适应窗口" onClick={onFit} data-testid={id('fit')}>
          <MaximizeIcon className="h-4 w-4" aria-hidden="true" />
        </Keycap>
      ) : null}
    </GlassPill>
  )
}
