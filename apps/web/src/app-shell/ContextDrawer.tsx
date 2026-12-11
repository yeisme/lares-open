import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import {
  Copy,
  Eye,
  EyeOff,
  Moon,
  MoreHorizontal,
  RefreshCw,
  Rows3,
  Rows4,
  Search,
  Sun,
  X,
} from 'lucide-react'
import { appStore, useAppState, type ContextDrawerState } from '../app/app-store'
import type { ApiErrorView } from '../app/api-transport'
import type { ControlPlaneEvent } from '../app/control-plane-stream'
import {
  ActionMenu,
  DEFAULT_SHELL_SHORTCUTS,
  InlineError,
  ScreenShareMaskToggle,
  ShortcutList,
  StatusPill,
  CopyableCodeChip,
  formatTimestamp,
  toast,
  useCopyFeedback,
  type ActionMenuItem,
} from '../primitives'
import { reconnectControlPlane, toggleShellDensity } from './shell-actions'
import type { ViewportTier } from './useViewportTier'

export interface ContextDrawerProps {
  tier: ViewportTier
}

type DrawerTab = 'events' | 'diagnostics' | 'shortcuts'

const TABS: readonly { id: DrawerTab; label: string }[] = [
  { id: 'events', label: 'SSE 事件' },
  { id: 'diagnostics', label: '连接诊断' },
  { id: 'shortcuts', label: '快捷键' },
]

function eventTypeClass(type: string): string {
  if (/(failed|error|lost|unavailable|locked)/i.test(type)) return 'bg-control text-destructive'
  if (/(expired|reconcile|warning|locked_awaiting)/i.test(type)) return 'bg-control text-warning'
  if (/(completed|done|succeeded|settled|synced)/i.test(type)) return 'bg-control text-success'
  return 'bg-control text-info'
}

export function ContextDrawer({ tier }: ContextDrawerProps) {
  const drawer = useAppState((s) => s.drawer)
  if (!drawer) return null
  // Keyed by drawer id so every drawer instance starts on its own default tab.
  return <DrawerPanel key={drawer.id} tier={tier} drawer={drawer} />
}

interface DrawerPanelProps {
  tier: ViewportTier
  drawer: ContextDrawerState
}

function DrawerPanel({ tier, drawer }: DrawerPanelProps) {
  const baseId = useId()
  const connectionState = useAppState((s) => s.connectionState)
  const reconcileReason = useAppState((s) => s.reconcileReason)
  const lastSeq = useAppState((s) => s.lastSeq)
  const recentEvents = useAppState((s) => s.recentEvents)
  const bootstrapError = useAppState((s) => s.bootstrapError)
  const bootstrap = useAppState((s) => s.bootstrap)
  const theme = useAppState((s) => s.theme)
  const density = useAppState((s) => s.density)
  const masked = useAppState((s) => s.screenShareMasked)
  const [copy] = useCopyFeedback()

  const [tab, setTab] = useState<DrawerTab>(() =>
    drawer.kind === 'reconcile' ? 'diagnostics' : 'events',
  )

  const statusKind =
    connectionState === 'synced'
      ? 'done'
      : connectionState === 'reconcile_required'
        ? 'needs_you'
        : connectionState === 'unavailable'
          ? 'failed'
          : 'working'

  const copySummary = () => {
    const summary = [
      `state: ${connectionState}`,
      `lastSeq: ${lastSeq}`,
      'endpoint: GET /v1/ui/events',
      `workspace: ${bootstrap?.workspace_root ?? '未连接'}`,
      `events: ${recentEvents.length}`,
    ].join('\n')
    void copy(summary).then((ok) => {
      if (ok) toast.done('诊断摘要已复制')
      else toast.warning('复制失败', { description: '剪贴板不可用，请手动选择文本。' })
    })
  }

  const moreItems: ActionMenuItem[] = [
    {
      id: 'view-theme',
      label: theme === 'dark' ? '深色石墨主题' : '浅色主题',
      group: '显示',
      checked: theme === 'dark',
      icon: theme === 'dark' ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />,
      onSelect: () => appStore.toggleTheme(),
    },
    {
      id: 'view-density',
      label: '舒适密度',
      group: '显示',
      checked: density === 'comfortable',
      icon:
        density === 'comfortable' ? (
          <Rows3 className="h-3.5 w-3.5" />
        ) : (
          <Rows4 className="h-3.5 w-3.5" />
        ),
      onSelect: toggleShellDensity,
    },
    {
      id: 'view-mask',
      label: '录屏遮罩',
      group: '显示',
      checked: masked,
      icon: masked ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />,
      onSelect: () => appStore.toggleScreenShareMask(),
    },
    { id: 'copy-summary', label: '复制诊断摘要', group: '操作', icon: <Copy className="h-3.5 w-3.5" />, onSelect: copySummary },
    {
      id: 'reconnect',
      label: '重新对账并重连',
      group: '操作',
      icon: <RefreshCw className="h-3.5 w-3.5" />,
      onSelect: reconnectControlPlane,
    },
  ]

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    setTab(TABS[nextIndex].id)
    document.getElementById(`${baseId}-tab-${TABS[nextIndex].id}`)?.focus()
  }

  const containerClass =
    tier === 'mobile'
      ? 'fixed inset-x-0 bottom-0 z-50 flex max-h-[75vh] flex-col rounded-t-xl border-t border-hairline bg-card shadow-shell-panel pb-[env(safe-area-inset-bottom)]'
      : tier === 'tablet'
        ? 'fixed top-12 right-4 bottom-4 z-40 flex w-[min(360px,calc(100vw-32px))] flex-col rounded-lg border border-hairline bg-sidebar shadow-shell-panel'
        : 'flex h-[calc(100vh-40px)] w-[360px] flex-col border-l border-hairline bg-sidebar'

  const panelId = `${baseId}-panel-${tab}`

  return (
    <aside data-testid="context-drawer" aria-label={drawer.title} className={containerClass}>
      <header className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">{drawer.title}</h2>
          {drawer.subtitle ? (
            <p className="truncate font-mono text-[11px] text-muted-foreground">{drawer.subtitle}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <ActionMenu
            align="end"
            ariaLabel="抽屉更多操作"
            menuTestId="drawer-more-menu"
            items={moreItems}
            trigger={(triggerProps) => (
              <button
                type="button"
                data-testid="drawer-more-trigger"
                aria-label="更多操作"
                {...triggerProps}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  triggerProps['aria-expanded']
                    ? 'bg-selected text-brand'
                    : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          />
          <button
            type="button"
            data-testid="close-context-drawer"
            aria-label="关闭上下文抽屉"
            onClick={() => appStore.closeDrawer()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div role="tablist" aria-label="抽屉视图" className="flex shrink-0 gap-1 border-b border-hairline px-2">
        {TABS.map((entry, index) => {
          const selected = entry.id === tab
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`${baseId}-tab-${entry.id}`}
              data-testid={`drawer-tab-${entry.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${entry.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(entry.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
              className={`flex h-control-h items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                selected
                  ? 'border-brand text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {entry.label}
              {entry.id === 'events' && recentEvents.length > 0 ? (
                <span className="rounded-sm bg-control px-1 py-px font-mono text-[10px] text-muted-foreground">
                  {recentEvents.length}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${baseId}-tab-${tab}`}
        tabIndex={0}
        data-testid={`drawer-panel-${tab}`}
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 text-xs outline-none"
      >
        {tab === 'events' ? <EventsTab events={recentEvents} baseId={baseId} /> : null}
        {tab === 'diagnostics' ? (
          <DiagnosticsTab
            connectionState={connectionState}
            statusKind={statusKind}
            lastSeq={lastSeq}
            workspaceRoot={bootstrap?.workspace_root ?? null}
            reconcileReason={reconcileReason}
            bootstrapError={bootstrapError}
            eventCount={recentEvents.length}
          />
        ) : null}
        {tab === 'shortcuts' ? <ShortcutList groups={DEFAULT_SHELL_SHORTCUTS} columns={1} /> : null}
      </div>
    </aside>
  )
}

interface EventsTabProps {
  events: readonly ControlPlaneEvent[]
  baseId: string
}

function EventsTab({ events, baseId }: EventsTabProps) {
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set())

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) return events
    return events.filter(
      (evt) =>
        evt.type.toLowerCase().includes(needle) ||
        evt.correlation_id.toLowerCase().includes(needle) ||
        JSON.stringify(evt.payload).toLowerCase().includes(needle),
    )
  }, [events, filter])

  const toggle = (seq: number) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(seq)) next.delete(seq)
      else next.add(seq)
      return next
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="relative flex items-center">
        <Search
          className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          type="search"
          data-testid="drawer-event-filter"
          aria-label="按事件类型或 correlation ID 过滤"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="按类型 / correlation ID / payload 过滤"
          className="h-control-h w-full rounded-md border border-hairline bg-card pl-7 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-1 focus:ring-ring"
        />
      </label>

      {events.length === 0 ? (
        <div className="rounded-md border border-hairline bg-card p-3 text-muted-foreground">
          尚未收到实时事件帧。
        </div>
      ) : filtered.length === 0 ? (
        <div data-testid="drawer-event-empty" className="rounded-md border border-dashed border-hairline bg-card p-3 text-center text-muted-foreground">
          没有匹配的事件。
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label="最近控制面事件">
          {filtered.slice(0, 30).map((evt) => (
            <EventRow
              key={`${evt.seq}-${evt.event_id}`}
              event={evt}
              open={expanded.has(evt.seq)}
              onToggle={() => toggle(evt.seq)}
              panelId={`${baseId}-event-${evt.seq}`}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

interface EventRowProps {
  event: ControlPlaneEvent
  open: boolean
  onToggle: () => void
  panelId: string
}

function EventRow({ event, open, onToggle, panelId }: EventRowProps) {
  const [copy, copyState] = useCopyFeedback()
  const json = JSON.stringify(event.payload, null, 2)
  const time = formatTimestamp(event.timestamp)

  return (
    <li
      data-testid={`drawer-event-${event.seq}`}
      className="rounded-md border border-hairline bg-card"
    >
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          data-testid={`drawer-event-toggle-${event.seq}`}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden="true"
            className={`font-mono text-[10px] leading-none text-muted-foreground transition-transform duration-150 motion-reduce:transition-none ${
              open ? 'rotate-90' : ''
            }`}
          >
            ›
          </span>
          <span className={`shrink-0 rounded-sm px-1.5 py-0.5 font-mono text-[10px] ${eventTypeClass(event.type)}`}>
            {event.type}
          </span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground">seq {event.seq}</span>
          {time ? (
            <time dateTime={time.iso ?? undefined} className="hidden shrink-0 font-mono text-[11px] text-muted-foreground sm:inline">
              {time.text}
            </time>
          ) : null}
        </button>
        <div className="min-w-0 max-w-[42%] shrink">
          <CopyableCodeChip
            value={event.correlation_id}
            label={`事件 ${event.seq} 的 correlation ID`}
            size="sm"
            tone="muted"
          />
        </div>
      </div>
      {open ? (
        <div id={panelId} data-testid={`drawer-event-payload-${event.seq}`} className="border-t border-hairline px-2 py-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-muted-foreground">payload</span>
            <button
              type="button"
              data-testid={`drawer-event-copy-${event.seq}`}
              onClick={() => {
                void copy(json).then((ok) => {
                  if (!ok) toast.warning('复制失败', { description: '剪贴板不可用，payload 仍可手动选择。' })
                })
              }}
              className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {copyState === 'copied' ? '已复制 JSON' : '复制 JSON'}
            </button>
          </div>
          <pre className="max-h-48 select-all overflow-auto rounded-md bg-surface-sunken p-2 font-mono text-[11px] leading-relaxed text-foreground">
            {json}
          </pre>
        </div>
      ) : null}
    </li>
  )
}

interface DiagnosticsTabProps {
  connectionState: string
  statusKind: 'done' | 'needs_you' | 'failed' | 'working'
  lastSeq: number
  workspaceRoot: string | null
  reconcileReason: string | null
  bootstrapError: ApiErrorView | null
  eventCount: number
}

function DiagnosticsTab({
  connectionState,
  statusKind,
  lastSeq,
  workspaceRoot,
  reconcileReason,
  bootstrapError,
  eventCount,
}: DiagnosticsTabProps) {
  return (
    <>
      <div className="flex items-center justify-between rounded-md border border-hairline bg-card p-3">
        <div>
          <div className="text-muted-foreground">实时流状态</div>
          <div className="mt-1 font-mono text-foreground">{connectionState}</div>
        </div>
        <StatusPill status={statusKind} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-hairline bg-card p-2.5">
          <div className="text-muted-foreground">SSE 游标 (seq)</div>
          <div className="mt-1 font-mono text-sm font-semibold text-foreground">{lastSeq}</div>
        </div>
        <div className="rounded-md border border-hairline bg-card p-2.5">
          <div className="text-muted-foreground">工作区</div>
          <div className="mt-1 truncate font-mono text-sm font-semibold text-foreground">
            {workspaceRoot ?? '未连接'}
          </div>
        </div>
      </div>

      <dl className="flex flex-col divide-y divide-hairline rounded-md border border-hairline bg-card">
        <div className="flex items-center justify-between gap-2 px-3 py-row-py">
          <dt className="text-muted-foreground">SSE 端点</dt>
          <dd>
            <CopyableCodeChip value="/v1/ui/events" label="SSE 端点" size="sm" tone="muted" />
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 py-row-py">
          <dt className="text-muted-foreground">最近事件</dt>
          <dd className="font-mono text-foreground">{eventCount} 帧</dd>
        </div>
        <div className="flex items-center justify-between gap-2 px-3 py-row-py">
          <dt className="text-muted-foreground">事件游标</dt>
          <dd className="font-mono text-foreground">{lastSeq > 0 ? `已推进到 ${lastSeq}` : '尚未收到首帧'}</dd>
        </div>
      </dl>

      <div className="flex items-center justify-between gap-2">
        <ScreenShareMaskToggle />
        <button
          type="button"
          data-testid="drawer-reconcile-button"
          onClick={reconnectControlPlane}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>重新对账</span>
        </button>
      </div>

      {reconcileReason ? (
        <div className="rounded-md border border-warning/40 bg-card p-3 font-mono text-warning">
          reconcile_required: {reconcileReason}
        </div>
      ) : null}

      {bootstrapError ? <InlineError error={bootstrapError} /> : null}
    </>
  )
}
