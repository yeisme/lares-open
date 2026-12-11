import * as React from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { ArrowLeftRightIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, XIcon } from 'lucide-react'
import { FOCUS_RING, TRANSITION_FAST, cn } from './primitives'

/**
 * 原生桌面壳原语（CodeAny / macOS 风格）：
 * - GroupedList / GroupedRow：整块圆角分组容器 + 内部 1px 发丝线分隔，替代「灰框套灰框」碎片卡片；
 * - SheetModal：macOS 分组弹窗（左 220px 雾灰目录 + 右清爽纯画布内容区 + Esc/关闭按钮）；
 * - TabStrip：40px 浏览器式顶部多标签栏（折叠侧栏 / 前进后退 / 活跃标签 / + 新建 / 右栏开关）；
 * - StatusDot：6px 极简语义状态点 + 轻文字，取代彩色重边框徽标堆叠；
 * - ContextHandoffDivider：跨模型 / 跨引擎上下文无缝交接内联分割线。
 */

export interface GroupedListProps extends React.HTMLAttributes<HTMLDivElement> {
  heading?: React.ReactNode
  action?: React.ReactNode
  testId?: string
}

export function GroupedList({ heading, action, testId, className, children, ...props }: GroupedListProps) {
  return (
    <section className={cn('flex flex-col gap-2', className)} data-testid={testId} {...props}>
      {heading || action ? (
        <div className="flex items-center justify-between gap-2 px-1">
          {heading ? <h3 className="text-xs font-medium text-muted-foreground">{heading}</h3> : <span />}
          {action ? <div className="flex items-center gap-1.5">{action}</div> : null}
        </div>
      ) : null}
      <div className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline bg-card">
        {children}
      </div>
    </section>
  )
}

export interface GroupedRowProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  meta?: React.ReactNode
  trailing?: React.ReactNode
  interactive?: boolean
  selected?: boolean
  testId?: string
}

export function GroupedRow({
  icon,
  title,
  description,
  meta,
  trailing,
  interactive = false,
  selected = false,
  testId,
  className,
  ...props
}: GroupedRowProps) {
  return (
    <div
      data-testid={testId}
      data-selected={selected ? 'true' : undefined}
      className={cn(
        'flex items-center justify-between gap-3 px-4 py-3 text-sm',
        interactive && `cursor-pointer hover:bg-control ${TRANSITION_FAST}`,
        selected && 'bg-selected',
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {icon ? <span className="mt-0.5 flex shrink-0 items-center text-muted-foreground">{icon}</span> : null}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium text-foreground">{title}</span>
            {meta ? <span className="flex items-center gap-1.5 text-xs text-muted-foreground">{meta}</span> : null}
          </div>
          {description ? (
            <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
      </div>
      {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
    </div>
  )
}

export type StatusDotTone = 'success' | 'info' | 'warning' | 'destructive' | 'neutral'

const STATUS_DOT_COLOR: Record<StatusDotTone, string> = {
  success: 'bg-success',
  info: 'bg-info',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  neutral: 'bg-muted-foreground/60',
}

export function StatusDot({
  tone = 'neutral',
  label,
  className,
}: {
  tone?: StatusDotTone
  label?: React.ReactNode
  className?: string
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs text-muted-foreground', className)}>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT_COLOR[tone])} />
      {label ? <span className="truncate">{label}</span> : null}
    </span>
  )
}

export interface SheetNavItem<T extends string = string> {
  id: T
  label: string
  hint?: string
  icon?: React.ComponentType<{ className?: string }>
  badge?: React.ReactNode
  group?: string
}

export interface SheetModalProps<T extends string = string> {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  subtitle?: string
  sidebarHeader?: React.ReactNode
  sidebarFooter?: React.ReactNode
  navItems?: readonly SheetNavItem<T>[]
  activeNav?: T
  onSelectNav?: (id: T) => void
  headerActions?: React.ReactNode
  testId?: string
  children: React.ReactNode
}

export function SheetModal<T extends string = string>({
  open,
  onOpenChange,
  title,
  subtitle,
  sidebarHeader,
  sidebarFooter,
  navItems,
  activeNav,
  onSelectNav,
  headerActions,
  testId,
  children,
}: SheetModalProps<T>) {
  const hasSidebar = Boolean(sidebarHeader || (navItems && navItems.length > 0) || sidebarFooter)
  const grouped = React.useMemo(() => {
    if (!navItems?.length) return []
    const order: string[] = []
    const map = new Map<string, SheetNavItem<T>[]>()
    for (const item of navItems) {
      const g = item.group ?? ''
      if (!map.has(g)) {
        order.push(g)
        map.set(g, [])
      }
      map.get(g)!.push(item)
    }
    return order.map((g) => ({ group: g, items: map.get(g)! }))
  }, [navItems])

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay animate-in fade-in-0" />
        <DialogPrimitive.Content
          data-testid={testId}
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 flex h-[min(82vh,700px)] w-[min(94vw,980px)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-xl border border-hairline bg-card text-card-foreground shadow-lift focus:outline-none"
        >
          {hasSidebar ? (
            <aside className="flex w-56 shrink-0 flex-col border-r border-hairline bg-sidebar p-3 max-[680px]:hidden">
              <div className="mb-3 px-2 pt-0.5">
                <DialogPrimitive.Title className="text-sm font-semibold text-foreground">{title}</DialogPrimitive.Title>
                {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
              </div>
              {sidebarHeader ? <div className="mb-3">{sidebarHeader}</div> : null}
              <nav className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto" aria-label={title}>
                {grouped.map((sec) => (
                  <div key={sec.group || '_root'} className="flex flex-col gap-0.5">
                    {sec.group ? (
                      <p className="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">{sec.group}</p>
                    ) : null}
                    {sec.items.map((item) => {
                      const Icon = item.icon
                      const active = item.id === activeNav
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => onSelectNav?.(item.id)}
                          data-testid={testId ? `${testId}-nav-${item.id}` : undefined}
                          aria-current={active ? 'page' : undefined}
                          className={cn(
                            `flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-meta ${TRANSITION_FAST} ${FOCUS_RING}`,
                            active
                              ? 'bg-control-active font-medium text-foreground'
                              : 'text-muted-foreground hover:bg-control hover:text-foreground',
                          )}
                        >
                          {Icon ? <Icon className="size-4 shrink-0" aria-hidden="true" /> : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{item.label}</span>
                            {item.hint ? (
                              <span className="block truncate text-xs text-muted-foreground">{item.hint}</span>
                            ) : null}
                          </span>
                          {item.badge ? <span className="shrink-0">{item.badge}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </nav>
              {sidebarFooter ? (
                <div className="mt-3 border-t border-hairline pt-3">{sidebarFooter}</div>
              ) : null}
            </aside>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
            <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-hairline px-5">
              <div className="flex min-w-0 items-center gap-2">
                {!hasSidebar ? (
                  <DialogPrimitive.Title className="truncate text-sm font-semibold text-foreground">{title}</DialogPrimitive.Title>
                ) : (
                  <span className="truncate text-sm font-semibold text-foreground">
                    {navItems?.find((n) => n.id === activeNav)?.label ?? title}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {headerActions}
                <DialogPrimitive.Close
                  aria-label="关闭"
                  data-testid={testId ? `${testId}-close` : undefined}
                  className={cn(
                    `inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-control hover:text-foreground ${TRANSITION_FAST} ${FOCUS_RING}`,
                  )}
                >
                  <XIcon className="size-4" aria-hidden="true" />
                </DialogPrimitive.Close>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

export interface DesktopTabItem {
  id: string
  label: string
  icon?: React.ReactNode
  tone?: StatusDotTone
  closable?: boolean
}

export interface TabStripProps {
  tabs: readonly DesktopTabItem[]
  activeId: string
  onSelect: (id: string) => void
  onClose?: (id: string) => void
  onAdd?: () => void
  onBack?: () => void
  onForward?: () => void
  leading?: React.ReactNode
  trailing?: React.ReactNode
  className?: string
  testId?: string
}

export function TabStrip({
  tabs,
  activeId,
  onSelect,
  onClose,
  onAdd,
  onBack,
  onForward,
  leading,
  trailing,
  className,
  testId,
}: TabStripProps) {
  const navBtn = `inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-control hover:text-foreground ${TRANSITION_FAST} ${FOCUS_RING}`
  return (
    <header
      data-testid={testId}
      className={cn(
        'flex h-10 shrink-0 items-center gap-1.5 border-b border-hairline bg-background px-2.5',
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-0.5">
        {leading}
        {onBack ? (
          <button type="button" onClick={onBack} aria-label="后退" className={navBtn}>
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
          </button>
        ) : null}
        {onForward ? (
          <button type="button" onClick={onForward} aria-label="前进" className={navBtn}>
            <ChevronRightIcon className="size-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div role="navigation" aria-label="工作标签" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeId
          return (
            <div
              key={tab.id}
              data-active={active ? 'true' : undefined}
              data-testid={testId ? `${testId}-tab-${tab.id}` : undefined}
              className={cn(
                `group flex h-7 max-w-[200px] shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs ${TRANSITION_FAST}`,
                active
                  ? 'bg-control-active font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-control hover:text-foreground',
              )}
            >
              <button
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => onSelect(tab.id)}
                className={cn('flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left', FOCUS_RING)}
              >
                {tab.icon ? <span className="shrink-0">{tab.icon}</span> : null}
                {tab.tone ? (
                  <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT_COLOR[tab.tone])} />
                ) : null}
                <span className="truncate">{tab.label}</span>
              </button>
              {tab.closable && onClose ? (
                <button
                  type="button"
                  aria-label={`关闭 ${tab.label}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onClose(tab.id)
                  }}
                  className={cn(
                    `inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-60 hover:bg-control-hover hover:text-foreground hover:opacity-100 ${TRANSITION_FAST}`,
                  )}
                >
                  <XIcon className="size-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          )
        })}
        {onAdd ? (
          <button
            type="button"
            onClick={onAdd}
            aria-label="新建标签"
            data-testid={testId ? `${testId}-add` : undefined}
            className={navBtn}
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {trailing ? <div className="flex shrink-0 items-center gap-1">{trailing}</div> : null}
    </header>
  )
}

export function ContextHandoffDivider({
  fromLabel,
  toLabel,
  className,
}: {
  fromLabel: string
  toLabel: string
  className?: string
}) {
  return (
    <div
      role="separator"
      aria-label={`上下文交接：${fromLabel} 到 ${toLabel}`}
      className={cn('my-4 flex items-center gap-3 text-xs text-muted-foreground', className)}
    >
      <span className="h-px flex-1 bg-hairline" aria-hidden="true" />
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <ArrowLeftRightIcon className="size-3 text-muted-foreground" aria-hidden="true" />
        <span>上下文交接</span>
        <span className="font-medium text-foreground">{fromLabel}</span>
        <span aria-hidden="true">→</span>
        <span className="font-medium text-info">{toLabel}</span>
      </span>
      <span className="h-px flex-1 bg-hairline" aria-hidden="true" />
    </div>
  )
}
