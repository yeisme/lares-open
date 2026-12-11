import { useState } from 'react'
import { Bell, BellOff, CheckCheck, ShieldAlert, Sparkles, Volume2, X } from 'lucide-react'

export type NotificationCategory = '审批' | '运行完成' | '配额预警'

export interface RuntimeNotification {
  id: string
  category: NotificationCategory
  title: string
  detail?: string
  timestamp: string
  read: boolean
}

const CATEGORIES: NotificationCategory[] = ['审批', '运行完成', '配额预警']

export interface NotificationCenterPopoverProps {
  notifications?: RuntimeNotification[]
  onNotificationsChange?: (next: RuntimeNotification[]) => void
  onSelectNotification?: (item: RuntimeNotification) => void
  className?: string
}

export function NotificationCenterPopover({
  notifications: controlledList,
  onNotificationsChange,
  onSelectNotification,
  className = '',
}: NotificationCenterPopoverProps) {
  const isControlled = controlledList !== undefined && onNotificationsChange !== undefined
  const [internalList, setInternalList] = useState<RuntimeNotification[]>(controlledList ?? [])
  const items = isControlled ? controlledList : internalList

  const [open, setOpen] = useState(false)
  const [activeFilter, setActiveFilter] = useState<'全部' | NotificationCategory>('全部')
  const [mutedCategories, setMutedCategories] = useState<Record<NotificationCategory, boolean>>({
    审批: false,
    运行完成: false,
    配额预警: false,
  })

  const updateList = (next: RuntimeNotification[]) => {
    if (!isControlled) {
      setInternalList(next)
    }
    onNotificationsChange?.(next)
  }

  const unreadCount = items.filter((n) => !n.read && !mutedCategories[n.category]).length

  const filteredItems =
    activeFilter === '全部' ? items : items.filter((n) => n.category === activeFilter)

  const handleMarkAllRead = () => {
    updateList(items.map((n) => ({ ...n, read: true })))
  }

  const handleSelectItem = (item: RuntimeNotification) => {
    if (!item.read) {
      updateList(items.map((n) => (n.id === item.id ? { ...n, read: true } : n)))
    }
    onSelectNotification?.(item)
  }

  const toggleMuteCategory = (cat: NotificationCategory) => {
    setMutedCategories((prev) => ({ ...prev, [cat]: !prev[cat] }))
  }

  const renderCategoryIcon = (cat: NotificationCategory) => {
    if (cat === '审批') return <ShieldAlert className="h-3.5 w-3.5 text-warning" />
    if (cat === '配额预警') return <BellOff className="h-3.5 w-3.5 text-destructive" />
    return <Sparkles className="h-3.5 w-3.5 text-success" />
  }

  return (
    <div className={`relative inline-flex ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="通知中心"
        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2 text-xs font-medium text-foreground shadow-hud-control transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Bell className="h-3.5 w-3.5 text-muted-foreground" />
        <span>通知</span>
        {unreadCount > 0 && (
          <span
            aria-label={`未读通知 ${unreadCount} 条`}
            className="rounded-full bg-attention px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-brand-foreground tabular-nums"
          >
            {unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="运行时通知中心"
          className="absolute right-0 bottom-9 z-50 w-84 rounded-lg border border-hairline bg-card p-2.5 text-card-foreground shadow-hud-lift"
        >
          <div className="mb-2 flex items-center justify-between border-b border-hairline pb-2">
            <span className="text-xs font-semibold text-foreground">通知中心</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleMarkAllRead}
                disabled={unreadCount === 0}
                className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-control-hover hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CheckCheck className="h-3 w-3" />
                <span>全部已读</span>
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="关闭通知中心"
                className="rounded p-1 text-muted-foreground hover:bg-control-hover hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-1">
            {(['全部', ...CATEGORIES] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveFilter(tab)}
                className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  activeFilter === tab
                    ? 'bg-selected text-foreground'
                    : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="mb-2 flex items-center justify-between gap-1 rounded-md bg-surface-sunken px-2 py-1.5">
            <span className="text-[11px] text-muted-foreground">静音分类:</span>
            <div className="flex items-center gap-1">
              {CATEGORIES.map((cat) => {
                const muted = mutedCategories[cat]
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => toggleMuteCategory(cat)}
                    aria-pressed={muted}
                    aria-label={`${muted ? '取消静音' : '静音'} ${cat}`}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                      muted
                        ? 'bg-muted text-muted-foreground line-through'
                        : 'bg-card text-foreground shadow-hud-control'
                    }`}
                  >
                    {muted ? <BellOff className="h-2.5 w-2.5" /> : <Volume2 className="h-2.5 w-2.5" />}
                    <span>{cat}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {filteredItems.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">暂无通知</div>
          ) : (
            <ul className="max-h-60 space-y-1 overflow-y-auto">
              {filteredItems.map((item) => {
                const isMuted = mutedCategories[item.category]
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectItem(item)}
                      className={`flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-control-hover ${
                        item.read || isMuted ? 'opacity-65' : 'bg-surface-raised'
                      }`}
                    >
                      <span className="mt-0.5 shrink-0">{renderCategoryIcon(item.category)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
                          <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                            {item.timestamp}
                          </span>
                        </div>
                        {item.detail && (
                          <div className="truncate text-[11px] text-muted-foreground">{item.detail}</div>
                        )}
                      </div>
                      {!item.read && !isMuted && (
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
