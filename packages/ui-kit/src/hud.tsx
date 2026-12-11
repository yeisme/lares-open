import * as React from 'react'
import { XIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, TRANSITION_FAST, cn } from './primitives'

/**
 * HUD 原语：浮动卡、玻璃胶囊、键帽、工具轨、选中胶囊、印章、庆祝、任务卡。
 * 视觉语言与 MuWeave 导演台同源：8px 间距代替分割线，强调色只给行动与焦点，所有动效只播一次。
 */

export function FloatCard({
  className,
  as: As = 'div',
  ...props
}: React.HTMLAttributes<HTMLElement> & { as?: 'div' | 'section' | 'aside' | 'nav' | 'header' | 'article' }) {
  return <As className={cn('rounded-lg border border-hairline bg-card text-card-foreground shadow-float', className)} {...props} />
}

export function GlassPill({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-component="glass-pill"
      className={cn('flex items-center gap-1 rounded-md border border-hairline bg-card p-1 shadow-float', className)}
      {...props}
    />
  )
}

type KeycapTone = 'key' | 'primary' | 'ghost' | 'danger'

export interface KeycapProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: KeycapTone
  size?: 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm'
  /** 选中态（工具轨 / 分段）：中性底，不画竖条 */
  active?: boolean
}

const KEY_TONE: Record<KeycapTone, string> = {
  key: 'bg-key text-key-ink shadow-key hover:brightness-[1.03] active:translate-y-px active:shadow-none',
  primary: 'bg-primary text-primary-foreground shadow-control hover:bg-primary/90 active:translate-y-px',
  ghost: 'text-muted-foreground hover:bg-control hover:text-foreground',
  danger: 'bg-destructive/10 text-destructive hover:bg-destructive/16 active:translate-y-px',
}

const KEY_SIZE = {
  sm: 'h-7 gap-1 px-2.5 text-xs',
  md: 'h-8 gap-1.5 px-3 text-xs',
  lg: 'h-10 gap-2 px-4 text-sm',
  icon: 'h-9 w-9',
  'icon-sm': 'h-7 w-7',
} as const

export const Keycap = React.forwardRef<HTMLButtonElement, KeycapProps>(
  ({ tone = 'key', size = 'md', active, className, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(
        `relative touch-hit inline-flex shrink-0 cursor-pointer select-none items-center justify-center rounded-md font-medium ${TRANSITION_FAST} motion-reduce:active:scale-100 disabled:active:scale-100 ${FOCUS_RING} ${DISABLED_STATE}`,
        KEY_TONE[tone],
        KEY_SIZE[size],
        active && tone !== 'primary' ? 'bg-selected bg-none text-foreground shadow-none' : null,
        className,
      )}
      {...props}
    />
  ),
)
Keycap.displayName = 'Keycap'

/** 键位提示（⌘J、Esc 等） */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-key px-1 font-mono text-[10px] font-medium text-key-ink shadow-key',
        className,
      )}
    >
      {children}
    </kbd>
  )
}

export interface ToolRailItem {
  id: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  active?: boolean
  disabled?: boolean
  onClick: () => void
  testId?: string
}

/** 左侧工具轨：分组之间 8px 间隔，图标键帽，选中用中性底 */
export function ToolRail({
  groups,
  label,
  orientation = 'vertical',
  className,
}: {
  groups: { id: string; label: string; items: ToolRailItem[] }[]
  label: string
  orientation?: 'vertical' | 'horizontal'
  className?: string
}) {
  const vertical = orientation === 'vertical'
  return (
    <FloatCard
      as="nav"
      aria-label={label}
      className={cn('flex gap-2 p-2', vertical ? 'flex-col' : 'flex-row', className)}
    >
      {groups.map((g) => (
        <div key={g.id} role="group" aria-label={g.label} className={cn('flex gap-1', vertical ? 'flex-col' : 'flex-row')}>
          {g.items.map((it) => {
            const Icon = it.icon
            return (
              <Keycap
                key={it.id}
                tone="ghost"
                size="icon"
                active={it.active}
                aria-pressed={it.active}
                aria-label={it.label}
                title={it.label}
                disabled={it.disabled}
                onClick={it.onClick}
                data-testid={it.testId}
              >
                <Icon className="h-4 w-4" />
              </Keycap>
            )
          })}
        </div>
      ))}
    </FloatCard>
  )
}

/** 分段键帽（页签） */
export function HudTabs<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
  testIdPrefix,
}: {
  value: T
  options: { id: T; label: string; count?: number }[]
  onChange: (id: T) => void
  label: string
  className?: string
  testIdPrefix?: string
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('inline-flex gap-1 rounded-md border border-hairline bg-control p-1', className)}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.id)}
            data-testid={testIdPrefix ? `${testIdPrefix}-${o.id}` : undefined}
            className={cn(
              `relative touch-hit inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-sm px-3 text-xs font-medium ${TRANSITION_FAST} ${FOCUS_RING}`,
              on ? 'bg-surface-raised text-foreground shadow-control' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.label}
            {o.count !== undefined ? (
              <span className={cn('tabular-nums text-muted-foreground')}>{o.count}</span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/** 场景标题卡：替代旧 PageHeader，浮在舞台上 */
export function SceneHeader({
  title,
  subtitle,
  icon: Icon,
  actions,
  className,
}: {
  title: string
  subtitle?: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <FloatCard as="header" className={cn('flex flex-wrap items-center justify-between gap-4 p-4', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {Icon ? (
          <span aria-hidden="true" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-key text-key-ink shadow-key">
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold tracking-tight text-foreground">{title}</h1>
          {subtitle ? <div className="truncate text-xs text-muted-foreground">{subtitle}</div> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </FloatCard>
  )
}

/** 选中胶囊：名字、状态、2–3 个动作；浮在舞台底部中间 */
export function SelectionPill({
  title,
  status,
  actions,
  onClose,
  className,
  testId,
}: {
  title: React.ReactNode
  status?: React.ReactNode
  actions?: React.ReactNode
  onClose?: () => void
  className?: string
  testId?: string
}) {
  return (
    <div
      role="status"
      data-testid={testId}
      className={cn(
        'flex max-w-full animate-rise items-center gap-2 rounded-lg border border-hairline bg-card py-2 pl-4 pr-2 shadow-lift',
        className,
      )}
    >
      <span className="min-w-0 truncate text-sm font-semibold text-foreground">{title}</span>
      {status ? <span className="shrink-0">{status}</span> : null}
      {actions ? <span className="flex shrink-0 items-center gap-1">{actions}</span> : null}
      {onClose ? (
        <Keycap tone="ghost" size="icon-sm" aria-label="取消选中" onClick={onClose}>
          <XIcon className="h-3.5 w-3.5" />
        </Keycap>
      ) : null}
    </div>
  )
}

/** 印章：「已批准」「本次结束」等一次性时刻 */
export function Stamp({ label, tone = 'neutral', className }: { label: string; tone?: 'neutral' | 'success' | 'info'; className?: string }) {
  const toneCls = tone === 'success' ? 'text-success' : tone === 'info' ? 'text-info' : 'text-foreground'
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'pointer-events-none select-none animate-stamp rounded-lg border-[3px] border-current bg-card/85 px-5 py-2 text-display font-black tracking-[0.2em] shadow-lift',
        toneCls,
        className,
      )}
    >
      {label}
    </div>
  )
}

const CONFETTI = Array.from({ length: 16 }, (_, i) => {
  const a = (i / 16) * Math.PI * 2
  const r = 48 + ((i * 37) % 30)
  return { cx: Math.round(Math.cos(a) * r), cy: Math.round(Math.sin(a) * r - 18), cr: ((i * 53) % 360) - 180, team: (i % 5) + 1 }
})
const TEAM_FILL = ['bg-team-1', 'bg-team-2', 'bg-team-3', 'bg-team-4', 'bg-team-5'] as const

/** 庆祝：16 粒彩纸散开一次（待处理清零时） */
export function Celebrate({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('pointer-events-none relative inline-block h-0 w-0', className)}>
      {CONFETTI.map((c, i) => (
        <span
          key={i}
          className={cn('absolute left-0 top-0 h-1.5 w-1 animate-confetti rounded-[1px]', TEAM_FILL[c.team - 1])}
          style={{ '--cx': `${c.cx}px`, '--cy': `${c.cy}px`, '--cr': `${c.cr}deg` } as React.CSSProperties}
        />
      ))}
    </span>
  )
}

/** d/t 分段进度条：每一段是一个目标点；完成段为成功色，可选「进行中」「受阻」段 */
export function QuestPips({
  done,
  total,
  className,
  label,
  active = 0,
  blocked = 0,
}: {
  done: number
  total: number
  className?: string
  label: string
  /** 紧跟在已完成之后、正在进行的段数 */
  active?: number
  /** 再往后受阻的段数 */
  blocked?: number
}) {
  const n = Math.max(0, Math.min(total, 12))
  const tone = (i: number) =>
    i < done ? 'bg-success' : i < done + active ? 'bg-agent-working' : i < done + active + blocked ? 'bg-destructive' : 'bg-foreground/15'
  return (
    <span role="img" aria-label={`${label} ${done}/${total}`} className={cn('inline-flex items-center gap-0.5', className)}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className={cn('h-1.5 w-2.5 rounded-[2px]', tone(i))} />
      ))}
      {total > n ? <span className="pl-1 text-[10px] tabular-nums text-muted-foreground">+{total - n}</span> : null}
    </span>
  )
}

export interface QuestCardItem {
  id: string
  title: string
  meta?: string
  done: number
  total: number
  onOpen?: () => void
}

/** 任务追踪卡：状态栏点开时浮出 */
export function QuestCard({
  heading,
  items,
  empty,
  footer,
  className,
}: {
  heading: React.ReactNode
  items: QuestCardItem[]
  empty: string
  footer?: React.ReactNode
  className?: string
}) {
  return (
    <FloatCard className={cn('w-80 max-w-[calc(100vw-1.5rem)] animate-rise p-4 shadow-lift', className)}>
      <div className="px-2 pb-2 text-xs font-semibold text-foreground">{heading}</div>
      {items.length === 0 ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((it) => (
            <li key={it.id}>
              <button
                type="button"
                onClick={it.onOpen}
                className={cn('flex w-full cursor-pointer flex-col gap-1 rounded-md px-2 py-2 text-left hover:bg-selected', TRANSITION_FAST, FOCUS_RING)}
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">{it.title}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {it.done}/{it.total}
                  </span>
                </span>
                <span className="flex items-center justify-between gap-2">
                  <QuestPips done={it.done} total={it.total} label={it.title} />
                  {it.meta ? <span className="truncate text-[10px] text-muted-foreground">{it.meta}</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {footer ? <div className="pt-2">{footer}</div> : null}
    </FloatCard>
  )
}

/** 舞台：石墨画布（顶部一团淡品牌光）的全幅区域，场景内容都画在上面 */
export function Stage({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('relative min-h-0 bg-canvas', className)} {...props} />
}
