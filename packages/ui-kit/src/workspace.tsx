import * as React from 'react'
import { createPortal } from 'react-dom'
import { ChevronRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { DISABLED_STATE, FOCUS_RING, HOVER_SURFACE, TRANSITION_FAST, cn } from './primitives'
import { FloatCard, Keycap } from './hud'
import { useT, type MessageKey } from './i18n'

/**
 * 工作区原语：所有页面共用的页面骨架、面板、可拖分栏、筛选条、目录树、右键菜单。
 * 同一套视觉：浮动卡 + 8px 间距，选中用中性底，强调色只给行动与焦点。
 */

/** 全站主工作区最大宽度约束（8px 栅格骨架共用） */
export const PAGE_MAX_W = 'max-w-[1480px]'

/** 页面骨架：最大宽度 + 纵向 16px（8px 栅格）间距；整页高度交给子面板自己滚动 */
export function WorkspacePage({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div data-component="workspace-page" data-grid="8px" className={cn('mx-auto flex h-full min-h-0 w-full flex-col gap-4', PAGE_MAX_W, className)} {...props} />
}

export function PanelHeader({
  title,
  icon: Icon,
  meta,
  actions,
  className,
}: {
  title?: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  meta?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div data-component="panel-header" data-grid="8px" className={cn('flex min-h-12 shrink-0 items-center justify-between gap-2 px-4 py-2', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {Icon ? <Icon className="h-4 w-4 shrink-0 text-muted-foreground" /> : null}
        {title ? <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">{title}</h2> : null}
        {meta ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  )
}

/** 五个主页面共用的外边距：标题在每页都落在同一位置，切页时不跳 */
export const PAGE_PAD = 'px-4 pb-6 pt-2'

/**
 * 统一工具栏：钉在页面顶部的一条紧凑栏，统一 8px 栅格与 4–8px 圆角（禁用毛玻璃）。
 * 左：分区页签；右：计数 + 主操作。secondary 是可选的第二行（类型 / 日期这类细筛选），横向放不下就横滑。
 */
export function PageBar({
  title,
  icon: Icon,
  meta,
  breadcrumbs,
  stats,
  tabs,
  actions,
  secondary,
  testId = 'page-bar',
  className,
}: {
  title?: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  meta?: React.ReactNode
  breadcrumbs?: React.ReactNode
  /** 页头计数：用 HeaderStat */
  stats?: React.ReactNode
  tabs?: React.ReactNode
  actions?: React.ReactNode
  secondary?: React.ReactNode
  testId?: string
  className?: string
}) {
  if (!title && !breadcrumbs && !tabs && !stats && !actions && !secondary) return null
  return (
    <div data-component="page-bar" data-grid="8px" data-testid={testId} className={cn('@container/pagebar z-20 min-h-12 shrink-0 rounded-lg bg-card px-4 py-2', className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {title || breadcrumbs ? (
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            {Icon ? <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
            {breadcrumbs ? <div className="min-w-0 text-xs text-muted-foreground">{breadcrumbs}</div> : null}
            {title ? <h1 data-testid={testId + '-title'} className="min-w-0 max-w-[min(52vw,32rem)] truncate text-sm font-semibold tracking-tight text-foreground">{title}</h1> : null}
            {meta ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{meta}</span> : null}
          </div>
        ) : null}
        {tabs ? <div className="flex min-h-8 shrink-0 items-center">{tabs}</div> : null}
        {stats || actions ? (
          <div data-testid={`${testId}-actions`} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 @3xl/pagebar:ml-auto @3xl/pagebar:justify-end">
            {stats ? (
              <dl className="flex items-center gap-4" data-testid={`${testId}-stats`}>
                {stats}
              </dl>
            ) : null}
            {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
          </div>
        ) : null}
      </div>
      {secondary ? (
        <div data-testid={`${testId}-secondary`} className="mt-2 flex min-w-0 items-center gap-2 overflow-x-auto scrollbar-none">
          {secondary}
        </div>
      ) : null}
    </div>
  )
}

/** 页头里的一个计数：数字在上（等宽数字），名字在下；不靠颜色区分，tone 只做提示 */
export function HeaderStat({ value, label, tone = 'neutral', testId }: { value: React.ReactNode; label: string; tone?: 'neutral' | 'info' | 'warning' | 'destructive' | 'success'; testId?: string }) {
  const t = { neutral: 'text-foreground', info: 'text-info', warning: 'text-warning', destructive: 'text-destructive', success: 'text-success' }[tone]
  return (
    <div className="flex flex-col-reverse items-end" data-testid={testId}>
      <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
      <dd className={cn('text-xl leading-7 font-light tabular-nums', t)}>{value}</dd>
    </div>
  )
}

/**
 * 右侧边栏的统一头部：返回 / 标题 / 右侧动作。会话检查器、资产预览、外壳边栏共用这一套，
 * 头部高度、字号、按钮尺寸一致，切换内容时位置不跳。
 */
export function PaneChrome({
  title,
  icon: Icon,
  meta,
  onBack,
  backLabel = '返回',
  actions,
  className,
  testId,
  titleTestId,
}: {
  title: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  meta?: React.ReactNode
  onBack?: () => void
  backLabel?: string
  actions?: React.ReactNode
  className?: string
  testId?: string
  titleTestId?: string
}) {
  return (
    <div data-testid={testId} className={cn('flex min-h-12 shrink-0 items-center gap-2 border-b border-hairline px-2 py-2', className)}>
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          aria-label={backLabel}
          title={backLabel}
          className={cn('grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING)}
        >
          <ChevronRightIcon className="size-4 rotate-180" aria-hidden="true" />
        </button>
      ) : null}
      {Icon ? <Icon className={cn('size-4 shrink-0 text-muted-foreground', !onBack && 'ml-1.5')} /> : null}
      {/* 标题优先：按内容宽度占位，挤不下时先截 meta（shrink 权重远大于标题），两者都留 hover title 兜底 */}
      <h2 data-testid={titleTestId} title={typeof title === 'string' ? title : undefined} className={cn('min-w-0 shrink truncate text-sm font-semibold tracking-tight text-foreground', !onBack && !Icon && 'pl-1.5')}>{title}</h2>
      {meta ? <span title={typeof meta === 'string' ? meta : undefined} className="ml-auto min-w-0 shrink-[999] truncate pl-1 text-right text-xs tabular-nums text-muted-foreground">{meta}</span> : null}
      {actions ? <div className={cn('flex shrink-0 items-center gap-1', !meta && 'ml-auto')}>{actions}</div> : null}
    </div>
  )
}

/** 边栏头部的图标按钮：28px 圆角方形、灰字，悬停变实 */
export function PaneIconButton({ label, className, children, ...rest }: { label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn('grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground', TRANSITION_FAST, HOVER_SURFACE, FOCUS_RING, DISABLED_STATE, className)}
      {...rest}
    >
      {children}
    </button>
  )
}

type PanelProps = {
  title?: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  meta?: React.ReactNode
  actions?: React.ReactNode
  bodyClassName?: string
  testId?: string
  as?: 'section' | 'aside' | 'div' | 'nav'
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>

/** 面板：浮动卡 + 可选标题行；正文自己滚动 */
export function Panel({ title, icon, meta, actions, children, className, bodyClassName, testId, as = 'section', ...rest }: PanelProps) {
  return (
    <FloatCard as={as} data-testid={testId} className={cn('flex min-h-0 min-w-0 flex-col', className)} {...rest}>
      {title || actions ? <PanelHeader title={title} icon={icon} meta={meta} actions={actions} /> : null}
      <div className={cn('scroll-region scroll-stable min-h-0 flex-1 overflow-auto', bodyClassName)} data-scroll-region={typeof title === 'string' ? title : '面板内容'}>
        {children}
      </div>
    </FloatCard>
  )
}

/** 小节标题：面板内分组，大写间距的灰色小字 */
export function SectionLabel({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-1 pb-1 pt-2 text-[11px] font-medium tracking-wide text-muted-foreground', className)} {...props} />
}

/**
 * 统计格：数字 + 说明，用于面板顶部的一排小指标。
 * 数字一律用前景色（一排彩色数字太吵）；色调只落在说明前的小形状上——
 * 圆点=进行中、三角=注意、叉=受阻、勾=成功，色弱也能分清。
 */
type StatTone = 'neutral' | 'info' | 'warning' | 'destructive' | 'success'

function ToneShape({ tone }: { tone: Exclude<StatTone, 'neutral'> }) {
  const color = { info: 'text-info', warning: 'text-warning', destructive: 'text-destructive', success: 'text-success' }[tone]
  return (
    <svg viewBox="0 0 8 8" aria-hidden="true" className={cn('size-2 shrink-0', color)} data-tone-shape={tone}>
      {tone === 'info' ? <circle cx="4" cy="4" r="3" fill="currentColor" /> : null}
      {tone === 'warning' ? <path d="M4 0.8 7.4 7H0.6Z" fill="currentColor" /> : null}
      {tone === 'destructive' ? <path d="M1.2 1.2 6.8 6.8M6.8 1.2 1.2 6.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /> : null}
      {tone === 'success' ? <path d="M1 4.2 3.2 6.3 7 1.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /> : null}
    </svg>
  )
}

export function StatTile({ value, label, tone = 'neutral', className }: { value: React.ReactNode; label: string; tone?: StatTone; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col rounded-md border border-hairline bg-muted/60 px-4 py-2', className)} data-tone={tone}>
      <span className="text-xl font-light tabular-nums leading-tight text-foreground">{value}</span>
      {/* 窄格（八格一排）下标签折两行而不截断；超两行才省略，悬停看全文 */}
      <span className="flex min-w-0 items-start gap-1 text-[11px] leading-4 text-muted-foreground" title={label}>
        {tone !== 'neutral' ? <span className="flex h-4 shrink-0 items-center"><ToneShape tone={tone} /></span> : null}
        <span className="line-clamp-2 break-words">{label}</span>
      </span>
    </div>
  )
}

/**
 * 可拖分栏：左右（或上下）两栏，中间一条把手可拖、可用方向键 / Home / End 调整，双击复位。
 * - 拖动期间只改本地状态，松手时调用一次 onSize（调用方通常据此写偏好）；键盘每次按键即提交。
 * - 传入 onCollapsedChange 后：拖过最小值再多 40px 即折叠，折叠后把手仍在，拖出 40px 即展开。
 * - maxRatio：最大值同时受容器尺寸比例限制。
 */
export const SPLIT_COLLAPSE_SLACK = 40

export function SplitPane({
  first,
  second,
  size,
  onSize,
  min = 180,
  max = 640,
  maxRatio,
  defaultSize,
  side = 'first',
  direction = 'row',
  collapsed,
  onCollapsedChange,
  handleSize = 8,
  variant = 'floating',
  label,
  className,
  testId,
}: {
  first: React.ReactNode
  second: React.ReactNode
  /** 受控一侧的像素尺寸（side 指定是哪一侧） */
  size: number
  onSize: (px: number) => void
  min?: number
  max?: number
  /** 0–1：最大值不超过容器该方向尺寸的比例 */
  maxRatio?: number
  defaultSize?: number
  side?: 'first' | 'second'
  direction?: 'row' | 'column'
  /** 收起受控一侧 */
  collapsed?: boolean
  /** 提供后启用「拖过最小值即折叠 / 拖出即展开」 */
  onCollapsedChange?: (collapsed: boolean) => void
  /** 把手占位（px），也就是两栏之间的间距（floating 变体使用） */
  handleSize?: number
  /** 分隔把手风格：floating 为浮动卡片间距把手（默认）；workbench 为 VS Code 风格 1px 贴合线 + 宽热区 */
  variant?: 'floating' | 'workbench'
  label: string
  className?: string
  testId?: string
}) {
  const row = direction === 'row'
  const isWorkbench = variant === 'workbench'
  const rootRef = React.useRef<HTMLDivElement>(null)
  const effMax = () => {
    const el = rootRef.current
    const box = el ? (row ? el.clientWidth : el.clientHeight) : 0
    const byRatio = maxRatio && box > 0 ? Math.floor(box * maxRatio) : Infinity
    return Math.max(min, Math.min(max, byRatio))
  }
  const clamp = (v: number) => Math.round(Math.min(effMax(), Math.max(min, v)))
  const [live, setLive] = React.useState<{ size: number; collapsed: boolean } | null>(null)
  const [dragging, setDragging] = React.useState(false)
  const drag = React.useRef<{ start: number; base: number; startCollapsed: boolean; last: { size: number; collapsed: boolean } } | null>(null)
  const isCollapsed = live ? live.collapsed : !!collapsed
  const shown = live && !live.collapsed ? live.size : size
  const canCollapse = !!onCollapsedChange

  const resolve = (raw: number): { size: number; collapsed: boolean } => {
    if (canCollapse) {
      if (raw < min - SPLIT_COLLAPSE_SLACK) return { size, collapsed: true }
      return { size: clamp(raw), collapsed: false }
    }
    return { size: clamp(raw), collapsed: false }
  }
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const startCollapsed = !!collapsed
    drag.current = { start: row ? e.clientX : e.clientY, base: startCollapsed ? 0 : size, startCollapsed, last: { size, collapsed: startCollapsed } }
    setDragging(true)
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const delta = (row ? e.clientX : e.clientY) - d.start
    const signed = side === 'first' ? delta : -delta
    let next: { size: number; collapsed: boolean }
    if (d.startCollapsed) next = signed > SPLIT_COLLAPSE_SLACK ? { size: clamp(Math.max(min, signed)), collapsed: false } : { size, collapsed: true }
    else next = resolve(d.base + signed)
    d.last = next
    setLive(next)
  }
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    drag.current = null
    setDragging(false)
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture?.(e.pointerId)
    if (!d) return
    setLive(null)
    const { size: s, collapsed: c } = d.last
    if (c !== d.startCollapsed) onCollapsedChange?.(c)
    if (!c && s !== size) onSize(s)
    else if (!c && d.startCollapsed) onSize(s)
  }
  const commit = (v: number) => {
    if (collapsed) onCollapsedChange?.(false)
    onSize(clamp(v))
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      // Home：受控一侧最小；End：最大
      commit(e.key === 'Home' ? min : effMax())
      return
    }
    const grow = row ? (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) : e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!grow) return
    e.preventDefault()
    const step = e.shiftKey ? 64 : 16
    commit((collapsed ? 0 : size) + (side === 'first' ? grow : -grow) * step)
  }
  const showHandle = !isCollapsed || canCollapse
  const fixed = isCollapsed ? undefined : { [row ? 'width' : 'height']: shown }
  const fixedCls = cn('flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden', isCollapsed && 'hidden')
  const flexCls = 'flex min-h-0 min-w-0 flex-1 flex-col'
  return (
    <div ref={rootRef} data-testid={testId} data-variant={variant} className={cn('flex min-h-0 min-w-0 flex-1', row ? 'flex-row' : 'flex-col', className)}>
      <div className={side === 'first' ? fixedCls : flexCls} style={side === 'first' ? fixed : undefined}>
        {first}
      </div>
      {showHandle ? (
        <div
          role="separator"
          aria-label={label}
          aria-orientation={row ? 'vertical' : 'horizontal'}
          aria-valuenow={isCollapsed ? 0 : shown}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={isCollapsed ? '已折叠' : `${shown}px`}
          tabIndex={0}
          data-testid={testId ? `${testId}-handle` : undefined}
          data-collapsed={isCollapsed ? 'true' : 'false'}
          data-variant={variant}
          data-dragging={dragging ? 'true' : 'false'}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onKeyDown={onKey}
          onDoubleClick={() => defaultSize !== undefined && commit(defaultSize)}
          style={isWorkbench ? undefined : { [row ? 'width' : 'height']: handleSize }}
          className={cn(
            'group relative z-10 flex shrink-0 touch-none items-center justify-center outline-none',
            row ? 'cursor-col-resize' : 'cursor-row-resize',
            isWorkbench && (row ? 'w-px' : 'h-px'),
          )}
        >
          {isWorkbench ? (
            <>
              <span aria-hidden="true" className={cn('absolute', row ? '-inset-x-1.5 inset-y-0' : '-inset-y-1.5 inset-x-0')} />
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute transition-[background-color,width,height] duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none',
                  row ? 'inset-y-0 left-1/2 -translate-x-1/2' : 'inset-x-0 top-1/2 -translate-y-1/2',
                  dragging
                    ? cn('bg-brand', row ? 'w-0.5' : 'h-0.5')
                    : cn(
                        'bg-hairline group-hover:bg-brand group-focus-visible:bg-brand',
                        row ? 'w-px group-hover:w-0.5 group-focus-visible:w-0.5' : 'h-px group-hover:h-0.5 group-focus-visible:h-0.5',
                      ),
                )}
              />
            </>
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                'rounded-sm bg-foreground/10 transition-[background-color,transform] duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none group-hover:bg-foreground/25 group-focus-visible:bg-foreground/40',
                row ? 'h-8 w-1' : 'h-1 w-8',
              )}
            />
          )}
        </div>
      ) : null}
      <div className={side === 'second' ? fixedCls : flexCls} style={side === 'second' ? fixed : undefined}>
        {second}
      </div>
    </div>
  )
}

/** 搜索框：6px 圆角条，带清除键；Esc 清空 */
export function SearchField({
  value,
  onChange,
  placeholder = '搜索',
  label,
  className,
  testId,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  label: string
  className?: string
  testId?: string
}) {
  return (
    <label className={cn('flex h-8 min-w-0 items-center gap-2 rounded-md border border-hairline bg-muted px-2 text-xs focus-within:ring-2 focus-within:ring-ring max-[820px]:h-11', className)}>
      <SearchIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <input
        type="search"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        data-testid={testId}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.stopPropagation()
            onChange('')
          }
        }}
        className="min-w-0 flex-1 self-stretch bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button type="button" aria-label="清除搜索" onClick={() => onChange('')} className={cn('cursor-pointer rounded-sm text-muted-foreground hover:text-foreground', TRANSITION_FAST, FOCUS_RING)}>
          <XIcon className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </label>
  )
}

/** 筛选芯片：可切换，带计数；选中是中性实底，不用彩色 */
export function FilterChip({
  active,
  count,
  icon: Icon,
  tone = 'key',
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  active?: boolean
  count?: number
  icon?: React.ComponentType<{ className?: string }>
  /** key：键帽（默认）；solid：实心方角标签（选中为前景色底） */
  tone?: 'key' | 'solid'
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        'relative touch-hit inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium',
        TRANSITION_FAST,
        FOCUS_RING,
        active
          ? tone === 'solid'
            ? 'bg-primary text-primary-foreground'
            : 'bg-key text-foreground shadow-key'
          : tone === 'solid'
            ? 'bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
            : 'text-muted-foreground hover:bg-selected hover:text-foreground',
        DISABLED_STATE,
        'disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
        className,
      )}
      {...props}
    >
      {Icon ? <Icon className="h-3.5 w-3.5" /> : null}
      {children}
      {count !== undefined ? <span className={cn('tabular-nums', active && tone === 'solid' ? 'text-primary-foreground/70' : 'text-muted-foreground')}>{count}</span> : null}
    </button>
  )
}

/** 筛选条：一行放搜索、芯片组与右侧动作；窄屏横向滚动不换行 */
/** `wrap`：控件多时折到下一行（不横向滚动、不遮住后面的筛选），适合筛选项多的页面 */
export function FilterBar({ className, children, end, wrap = false }: { className?: string; children: React.ReactNode; end?: React.ReactNode; wrap?: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [fade, setFade] = React.useState<{ l: boolean; r: boolean }>({ l: false, r: false })
  const measure = React.useCallback(() => {
    const el = ref.current
    if (!el) return
    const l = el.scrollLeft > 2
    const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setFade((p) => (p.l === l && p.r === r ? p : { l, r }))
  }, [])
  React.useLayoutEffect(() => {
    measure()
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  })
  const mask = fade.l && fade.r ? '[mask-image:linear-gradient(to_right,transparent,black_20px,black_calc(100%-20px),transparent)]' : fade.r ? '[mask-image:linear-gradient(to_right,black_calc(100%-20px),transparent)]' : fade.l ? '[mask-image:linear-gradient(to_right,transparent,black_20px)]' : ''
  return (
    <div className={cn('flex min-h-11 gap-2 px-4 py-2', wrap ? 'items-start' : 'items-center', className)}>
      <div
        ref={ref}
        onScroll={measure}
        data-overflow={!wrap && fade.r ? 'true' : 'false'}
        className={cn('flex min-w-0 flex-1 items-center gap-2', wrap ? 'flex-wrap gap-y-1' : ['overflow-x-auto scrollbar-none', mask])}
      >
        {children}
      </div>
      {end ? <div className="flex shrink-0 items-center gap-1">{end}</div> : null}
    </div>
  )
}

/** 目录树一行：可展开、可选中、带计数；层级用缩进，不画线 */
export function TreeRow({
  depth = 0,
  label,
  icon: Icon,
  count,
  selected,
  expanded,
  onToggle,
  onSelect,
  onContextMenu,
  testId,
}: {
  depth?: number
  label: React.ReactNode
  icon?: React.ComponentType<{ className?: string }>
  count?: number
  selected?: boolean
  /** undefined 表示叶子 */
  expanded?: boolean
  onToggle?: () => void
  onSelect: () => void
  onContextMenu?: (e: React.MouseEvent) => void
  testId?: string
}) {
  return (
    <div
      role="treeitem"
      aria-selected={selected}
      aria-expanded={expanded}
      aria-level={depth + 1}
      tabIndex={selected ? 0 : -1}
      data-testid={testId}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        } else if ((e.key === 'ArrowRight' && expanded === false) || (e.key === 'ArrowLeft' && expanded === true)) {
          e.preventDefault()
          onToggle?.()
        }
      }}
      style={{ paddingLeft: 6 + depth * 14 }}
      className={cn(
        'flex h-8 cursor-pointer items-center gap-2 rounded-md pr-2 text-xs in-data-[density=comfortable]:h-9',
        TRANSITION_FAST,
        FOCUS_RING,
        selected ? 'bg-selected font-medium text-foreground' : 'text-muted-foreground hover:bg-selected/60 hover:text-foreground',
      )}
    >
      <span
        aria-hidden="true"
        onClick={(e) => {
          if (expanded === undefined) return
          e.stopPropagation()
          onToggle?.()
        }}
        className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
      >
        {expanded === undefined ? null : <ChevronRightIcon className={cn('h-3 w-3 transition-transform duration-(--motion-fast) ease-(--ease-spring) motion-reduce:transition-none', expanded && 'rotate-90')} />}
      </span>
      {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" /> : null}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined ? <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span> : null}
    </div>
  )
}

export interface ContextMenuItem {
  id: string
  label: string
  icon?: React.ComponentType<{ className?: string }>
  hint?: string
  danger?: boolean
  /** 不可用时给原因，菜单里显示成灰字 */
  disabledReason?: string
  onSelect?: () => void
  /** 在该项之前画一条分组间隔 */
  separated?: boolean
  /** 二级菜单（只支持一层）：→ / Enter / 悬停打开，← / Esc 回到上一层 */
  children?: ContextMenuItem[]
  /** 二级菜单里标出当前值 */
  checked?: boolean
}

function MenuRows({
  items,
  active,
  setActive,
  run,
  testId,
  sub,
  onHoverSub,
}: {
  items: ContextMenuItem[]
  active: number
  setActive: (i: number) => void
  run: (it: ContextMenuItem, i: number) => void
  testId: string
  sub?: number | null
  onHoverSub?: (i: number | null) => void
}) {
  return (
    <>
      {items.map((it, i) => {
        const Icon = it.icon
        const hasSub = Boolean(it.children?.length)
        return (
          <React.Fragment key={it.id}>
            {it.separated && i > 0 ? <div role="separator" className="mx-2 my-1 h-px bg-border" /> : null}
            <div
              role={it.checked !== undefined ? 'menuitemradio' : 'menuitem'}
              aria-checked={it.checked}
              aria-disabled={it.disabledReason ? true : undefined}
              aria-haspopup={hasSub ? 'menu' : undefined}
              aria-expanded={hasSub ? sub === i : undefined}
              data-testid={`${testId}-${it.id}`}
              data-menu-index={i}
              title={it.disabledReason}
              onPointerEnter={() => {
                if (it.disabledReason) return
                setActive(i)
                onHoverSub?.(hasSub ? i : null)
              }}
              onClick={() => run(it, i)}
              className={cn(
                'flex h-8 cursor-pointer items-center gap-2 rounded-md px-2',
                it.disabledReason ? 'cursor-not-allowed opacity-50' : i === active || sub === i ? 'bg-selected' : null,
                it.danger ? 'text-destructive' : 'text-foreground',
              )}
            >
              {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" /> : it.checked ? <span aria-hidden="true" className="grid w-3.5 place-items-center"><span className="size-1.5 rounded-full bg-foreground" /></span> : <span className="w-3.5" />}
              <span className={cn('min-w-0 flex-1 truncate', it.checked && 'font-medium')}>{it.label}</span>
              {it.disabledReason ? (
                <span className="max-w-[110px] truncate text-[11px] text-muted-foreground">{it.disabledReason}</span>
              ) : it.hint ? (
                <span className="font-mono text-[11px] text-muted-foreground">{it.hint}</span>
              ) : null}
              {hasSub ? <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
            </div>
          </React.Fragment>
        )
      })}
    </>
  )
}

const menuShell = 'min-w-[208px] max-w-[300px] rounded-lg border border-hairline bg-card p-1 text-xs shadow-lift outline-none'

/**
 * 右键菜单：贴着指针打开，贴边翻转；方向键 / Home / End 移动，Enter 执行，Esc 或点外面关闭。
 * 带 children 的项是二级菜单：→ 或 Enter 打开，← / Esc 回来；二级菜单画在主菜单里面，点它不算点外面。
 * 声明 data-esc-owner，外壳的 Esc 菜单会让位。
 */
export function ContextMenu({
  at,
  items,
  onClose,
  label,
  title,
  testId = 'context-menu',
}: {
  at: { x: number; y: number } | null
  items: ContextMenuItem[]
  onClose: () => void
  label: string
  title?: React.ReactNode
  testId?: string
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const subRef = React.useRef<HTMLDivElement>(null)
  const [pos, setPos] = React.useState<{ left: number; top: number } | null>(null)
  const [active, setActive] = React.useState(0)
  const [sub, setSub] = React.useState<number | null>(null)
  const [subActive, setSubActive] = React.useState(0)
  const [subPos, setSubPos] = React.useState<{ left: number; top: number } | null>(null)
  const enabledOf = (list: ContextMenuItem[]) => list.map((it, i) => (it.disabledReason ? -1 : i)).filter((i) => i >= 0)
  const enabled = enabledOf(items)
  const subItems = sub !== null ? (items[sub]?.children ?? []) : []
  const subEnabled = enabledOf(subItems)

  React.useLayoutEffect(() => {
    if (!at) return setPos(null)
    const el = ref.current
    const w = el?.offsetWidth ?? 220
    const h = el?.offsetHeight ?? 240
    const left = at.x + w + 8 > window.innerWidth ? Math.max(8, at.x - w) : at.x
    const top = at.y + h + 8 > window.innerHeight ? Math.max(8, at.y - h) : at.y
    setPos({ left, top })
    setActive(enabled[0] ?? 0)
    setSub(null)
    // 打开后焦点立即进菜单（不等下一轮，否则紧跟着的按键会落到菜单外）
    el?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at?.x, at?.y])

  // 二级菜单：默认贴在该项右边，放不下就翻到左边；纵向放不下就往上挪
  React.useLayoutEffect(() => {
    if (sub === null || !ref.current || !pos) return setSubPos(null)
    const row = ref.current.querySelector<HTMLElement>(`[data-menu-index="${sub}"]`)
    const panel = subRef.current
    if (!row) return
    const w = panel?.offsetWidth ?? 208
    const h = panel?.offsetHeight ?? 200
    const parentW = ref.current.offsetWidth
    const rightRoom = window.innerWidth - (pos.left + parentW)
    const left = rightRoom >= w + 8 ? parentW - 4 : -w + 4
    const absTop = pos.top + row.offsetTop - 4
    const top = absTop + h + 8 > window.innerHeight ? Math.max(8 - pos.top, window.innerHeight - 8 - h - pos.top) : row.offsetTop - 4
    setSubPos({ left, top })
  }, [sub, pos, subItems.length])

  React.useEffect(() => {
    if (!at) return
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const blur = () => onClose()
    // 焦点万一不在菜单里，Esc 也要能关
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || ref.current?.contains(e.target as Node)) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', esc, true)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', blur)
    return () => {
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', blur)
    }
  }, [at, onClose])

  if (!at || typeof document === 'undefined') return null
  const openSub = (i: number, focus: boolean) => {
    const list = items[i]?.children ?? []
    setSub(i)
    setSubActive(enabledOf(list)[0] ?? 0)
    if (focus) window.requestAnimationFrame(() => subRef.current?.focus({ preventScroll: true }))
  }
  const closeSub = () => {
    setSub(null)
    ref.current?.focus({ preventScroll: true })
  }
  const run = (it: ContextMenuItem, i: number) => {
    if (it.disabledReason) return
    if (it.children?.length) return openSub(i, true)
    onClose()
    it.onSelect?.()
  }
  const runSub = (it: ContextMenuItem) => {
    if (it.disabledReason) return
    onClose()
    it.onSelect?.()
  }
  const move = (e: React.KeyboardEvent, list: number[], cur: number, set: (i: number) => void): boolean => {
    const k = list.indexOf(cur)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const d = e.key === 'ArrowDown' ? 1 : -1
      set(list[(k + d + list.length) % list.length] ?? 0)
      return true
    }
    if (e.key === 'Home' || e.key === 'End') {
      set((e.key === 'Home' ? list[0] : list[list.length - 1]) ?? 0)
      return true
    }
    return false
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== ref.current) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (move(e, enabled, active, setActive)) {
      e.preventDefault()
      setSub(null)
    } else if (e.key === 'ArrowRight' && items[active]?.children?.length) {
      e.preventDefault()
      openSub(active, true)
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const it = items[active]
      if (it) run(it, active)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }
  const onSubKey = (e: React.KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'ArrowLeft') {
      e.preventDefault()
      closeSub()
    } else if (move(e, subEnabled, subActive, setSubActive)) {
      e.preventDefault()
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const it = subItems[subActive]
      if (it) runSub(it)
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      data-testid={testId}
      data-esc-owner=""
      onKeyDown={onKey}
      // 菜单 portal 到 body，但 React 事件仍沿组件树冒泡：别让外层的拖动手势抢走指针
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos?.left ?? at.x, top: pos?.top ?? at.y, visibility: pos ? 'visible' : 'hidden' }}
      className={cn('fixed z-[80] animate-pop', menuShell)}
    >
      {title ? <div className="truncate px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">{title}</div> : null}
      <MenuRows items={items} active={active} setActive={setActive} run={run} testId={testId} sub={sub} onHoverSub={(i) => (i === null ? setSub(null) : sub !== i && openSub(i, false))} />
      {sub !== null && subItems.length ? (
        <div
          ref={subRef}
          role="menu"
          aria-label={items[sub]?.label}
          tabIndex={-1}
          data-testid={`${testId}-sub`}
          onKeyDown={onSubKey}
          style={{ left: subPos?.left ?? 0, top: subPos?.top ?? 0, visibility: subPos ? 'visible' : 'hidden' }}
          className={cn('absolute animate-pop', menuShell)}
        >
          <MenuRows items={subItems} active={subActive} setActive={setSubActive} run={(it) => runSub(it)} testId={`${testId}-${items[sub]?.id}`} />
        </div>
      ) : null}
    </div>,
    document.body,
  )
}

/** 便捷钩子：管理右键菜单的位置与目标 */
export function useContextMenu<T>() {
  const [state, setState] = React.useState<{ at: { x: number; y: number }; target: T } | null>(null)
  const open = React.useCallback((e: { clientX: number; clientY: number; preventDefault?: () => void }, target: T) => {
    e.preventDefault?.()
    setState({ at: { x: e.clientX, y: e.clientY }, target })
  }, [])
  const close = React.useCallback(() => setState(null), [])
  return { at: state?.at ?? null, target: state?.target ?? null, open, close }
}

/** 视图里的小键帽组：放在面板标题行右侧，例如「列表 / 网格」 */
export function IconToggleGroup<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { id: T; label: string; icon: React.ComponentType<{ className?: string }> }[]
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex gap-0.5 rounded-md bg-muted p-0.5">
      {options.map((o) => {
        const Icon = o.icon
        return (
          <Keycap
            key={o.id}
            role="radio"
            aria-checked={value === o.id}
            aria-label={o.label}
            title={o.label}
            tone="ghost"
            size="icon-sm"
            active={value === o.id}
            onClick={() => onChange(o.id)}
          >
            <Icon className="h-3.5 w-3.5" />
          </Keycap>
        )
      })}
    </div>
  )
}

export type SectionNavItem<T extends string> = {
  id: T
  label: string
  icon?: React.ComponentType<{ className?: string }>
  count?: number
  hint?: string
  /** 有需要你处理的东西时给计数一个提醒色 */
  attention?: boolean
}

/**
 * 页面目录：宽屏是左侧竖排目录（图标 + 名字 + 一句说明 + 计数），窄屏收成一行可横滑的芯片。
 * mode=tabs 时是 tablist（切换内容）；mode=links 时是跳转到页内分区（aria-current）。
 */
export function SectionNav<T extends string>({
  value,
  options,
  onChange,
  label,
  mode = 'tabs',
  testIdPrefix,
  header,
  footer,
  className,
  vertical = false,
}: {
  value: T
  options: SectionNavItem<T>[]
  onChange: (id: T) => void
  label: string
  mode?: 'tabs' | 'links'
  testIdPrefix?: string
  header?: React.ReactNode
  footer?: React.ReactNode
  className?: string
  /** 始终竖排（放进三栏页的列表栏时用；默认按 navl 容器宽度切换） */
  vertical?: boolean
}) {
  const tabs = mode === 'tabs'
  // 竖排时直接套用「宽」样式，不看容器
  const w = (cls: string) => (vertical ? cn(cls.replace(/@5xl\/navl:/g, '')) : cls)
  return (
    <FloatCard as="nav" aria-label={label} className={cn(vertical ? 'flex min-w-0 flex-col border-0 bg-transparent p-0 shadow-none' : 'flex min-w-0 flex-col p-2 @5xl/navl:sticky @5xl/navl:top-0 @5xl/navl:p-2', className)}>
      {header ? <div className={w("hidden px-2 pb-2 pt-1 @5xl/navl:block")}>{header}</div> : null}
      <div
        role={tabs ? 'tablist' : undefined}
        aria-orientation={tabs ? 'vertical' : undefined}
        aria-label={tabs ? label : undefined}
        className={w("flex gap-1 overflow-x-auto scrollbar-none @5xl/navl:flex-col @5xl/navl:overflow-visible")}
        onKeyDown={(e) => {
          if (!tabs) return
          const i = options.findIndex((o) => o.id === value)
          const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
          if (!step || i < 0) return
          e.preventDefault()
          const next = options[(i + step + options.length) % options.length]!
          onChange(next.id)
          const list = e.currentTarget
          requestAnimationFrame(() => (list.querySelector(`[data-nav-id="${next.id}"]`) as HTMLElement | null)?.focus())
        }}
      >
        {options.map((o) => {
          const on = o.id === value
          const Icon = o.icon
          return (
            <button
              key={o.id}
              type="button"
              role={tabs ? 'tab' : undefined}
              aria-selected={tabs ? on : undefined}
              aria-current={!tabs && on ? 'location' : undefined}
              tabIndex={tabs && !on ? -1 : undefined}
              data-nav-id={o.id}
              data-testid={testIdPrefix ? `${testIdPrefix}-${o.id}` : undefined}
              onClick={() => onChange(o.id)}
              className={cn(
                'group flex shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left',
                TRANSITION_FAST,
                FOCUS_RING,
                w('h-8 @5xl/navl:h-auto @5xl/navl:min-h-11 @5xl/navl:py-2'),
                on ? 'bg-selected text-foreground' : 'text-muted-foreground hover:bg-selected/60 hover:text-foreground',
              )}
            >
              {Icon ? (
                <span
                  aria-hidden="true"
                  className={cn(w('hidden h-7 w-7 shrink-0 items-center justify-center rounded-sm @5xl/navl:inline-flex'), on ? 'bg-key text-foreground shadow-key' : 'bg-muted')}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
              ) : null}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-xs font-medium">{o.label}</span>
                {o.hint ? <span className={w("hidden truncate text-[11px] font-normal text-muted-foreground @5xl/navl:block")}>{o.hint}</span> : null}
              </span>
              {o.count !== undefined ? (
                <span
                  className={cn(
                    'shrink-0 rounded-sm px-1.5 text-[11px] tabular-nums',
                    o.attention && o.count > 0 ? 'bg-warning/15 text-warning' : 'text-muted-foreground',
                  )}
                >
                  {o.count}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
      {footer ? <div className={w("hidden border-t border-hairline px-2 pt-2 @5xl/navl:mt-2 @5xl/navl:block")}>{footer}</div> : null}
    </FloatCard>
  )
}

/**
 * 带左侧目录的页面：可用宽度够（容器 ≥ 64rem）时两栏、目录粘在左边，不够时目录收成上方一行。
 * 按容器宽度而不是视口切换：有侧栏、白板占位时也不会把正文挤窄。SectionNav 的宽窄样式跟着同一个容器。
 */
export function NavLayout({ nav, children, className }: { nav: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className="@container/navl min-w-0">
      <div className={cn('grid min-w-0 grid-cols-1 items-start gap-4 @5xl/navl:grid-cols-[232px_minmax(0,1fr)]', className)}>
        {nav}
        <div className="min-w-0 space-y-4">{children}</div>
      </div>
    </div>
  )
}

/**
 * 统一骨架屏：读取中时先占住版面（标题条 + 几行），不再是一句居中的「正在读取…」。
 * variant='list' 是卡片里的头像行；'lines' 是不带卡片的几条文字条，给面板内小区块、弹层用。
 * 读屏器只听到 label（默认「正在读取…」）；条块本身是装饰，减少动效时静止。
 */
export function Skeleton({
  label,
  labelKey = 'loading.default',
  rows = 3,
  header = false,
  variant = 'list',
  className,
  testId = 'skeleton',
}: {
  label?: string
  /** 没有现成文案时直接给 i18n key，由骨架自己按当前语言取 */
  labelKey?: MessageKey
  rows?: number
  header?: boolean
  variant?: 'list' | 'lines'
  className?: string
  testId?: string
}) {
  const t = useT()
  const text = label ?? t(labelKey)
  const bar = 'block animate-skeleton rounded-sm motion-reduce:animate-none'
  return (
    <div role="status" aria-live="polite" className={cn(variant === 'lines' ? 'space-y-2 py-1' : 'space-y-3', className)} data-testid={testId} data-skeleton={variant}>
      <span className="sr-only">{text}</span>
      {variant === 'lines' ? (
        <div aria-hidden="true" className="space-y-2">
          {Array.from({ length: rows }, (_, i) => (
            <span key={i} className={cn(bar, 'h-3 bg-foreground/[0.07]')} style={{ width: `${84 - ((i * 23) % 40)}%` }} />
          ))}
        </div>
      ) : (
        <div aria-hidden="true" className="space-y-3">
          {header ? (
            <div className="flex h-12 flex-col justify-center gap-1.5">
              <span className={cn(bar, 'h-5 w-28 bg-foreground/10')} />
              <span className={cn(bar, 'h-3.5 w-64 max-w-full bg-foreground/[0.07]')} />
            </div>
          ) : null}
          <div className="space-y-2 rounded-lg border border-hairline bg-card p-(--card-pad) shadow-float">
            {Array.from({ length: rows }, (_, i) => (
              <div key={i} className="flex min-h-(--row-h) items-center gap-3">
                <span className="size-8 shrink-0 animate-skeleton rounded-md bg-foreground/[0.07] motion-reduce:animate-none" />
                <span className="flex-1 space-y-1.5">
                  <span className={cn(bar, 'h-3.5 bg-foreground/10')} style={{ width: `${72 - ((i * 17) % 30)}%` }} />
                  <span className={cn(bar, 'h-3 bg-foreground/[0.07]')} style={{ width: `${48 - ((i * 11) % 20)}%` }} />
                </span>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{text}</p>
        </div>
      )}
    </div>
  )
}
