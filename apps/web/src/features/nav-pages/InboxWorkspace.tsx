import { useEffect, useMemo, useState } from 'react'
import { Bell, Check, Clock, RefreshCw, Siren, X } from 'lucide-react'
import { ScreenShareMask, StatusPill, Keycap } from '../../primitives'
import {
  INBOX_TABS,
  MOCK_INBOX,
  type InboxItem,
  type InboxKind,
} from './mock-data'
import {
  Card,
  FailClosedNotice,
  SNOOZE_PRESETS,
  btnDangerClass,
  btnGhostClass,
  btnPrimaryClass,
  formatClock,
  formatStamp,
  snoozeDeadline,
  useMockMode,
  useNowMs,
  type SnoozePreset,
} from './nav-pages-shared'

type Resolution = 'approved' | 'rejected' | 'reconciled' | 'read'

interface ItemState {
  resolution?: Resolution
  snoozedUntil?: string
}

export interface InboxWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
  /** Test-only deterministic clock. */
  nowMs?: number
}

const KIND_BADGE: Record<InboxKind, { status: 'needs_you' | 'unknown' | 'done'; label: string }> = {
  approval: { status: 'needs_you', label: '待审批' },
  reconcile: { status: 'unknown', label: '未知对账' },
  notice: { status: 'done', label: '通知' },
}

export function InboxWorkspace({ className = '', mockMode, nowMs }: InboxWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const now = useNowMs(nowMs)
  const [tab, setTab] = useState<'all' | InboxKind>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [itemState, setItemState] = useState<Record<string, ItemState>>({})
  const [lastAction, setLastAction] = useState<string | null>(null)

  const resolveItem = (item: InboxItem, resolution: Resolution) => {
    setItemState((prev) => ({ ...prev, [item.id]: { ...prev[item.id], resolution } }))
    const verb = resolution === 'approved' ? '已批准' : resolution === 'rejected' ? '已拒绝' : resolution === 'reconciled' ? '已对账' : '已标记已读'
    setLastAction(`${verb}：${item.title}`)
  }

  const snoozeItem = (item: InboxItem, preset: SnoozePreset) => {
    const until = snoozeDeadline(preset, now)
    setItemState((prev) => ({ ...prev, [item.id]: { ...prev[item.id], snoozedUntil: until } }))
    setLastAction(`已暂缓至 ${formatClock(until)}：${item.title}`)
  }

  const unsnoozeItem = (item: InboxItem) => {
    setItemState((prev) => {
      const next = { ...prev[item.id] }
      delete next.snoozedUntil
      return { ...prev, [item.id]: next }
    })
    setLastAction(`已恢复到分诊队列：${item.title}`)
  }

  const isVisible = (item: InboxItem): boolean => {
    const st = itemState[item.id]
    if (st?.resolution) return false
    if (st?.snoozedUntil && Date.parse(st.snoozedUntil) > now) return false
    return true
  }

  const visible = useMemo(
    () => MOCK_INBOX.filter((item) => isVisible(item) && (tab === 'all' || item.kind === tab)),
    [itemState, tab, now],
  )
  const visibleIds = useMemo(() => visible.map((item) => item.id), [visible])
  const snoozed = useMemo(
    () => MOCK_INBOX.filter((item) => {
      const st = itemState[item.id]
      return !st?.resolution && Boolean(st?.snoozedUntil) && Date.parse(st?.snoozedUntil ?? '') > now
    }),
    [itemState, now],
  )

  const activeId = selectedId && visibleIds.includes(selectedId) ? selectedId : (visibleIds[0] ?? null)
  const activeItem = MOCK_INBOX.find((item) => item.id === activeId) ?? null

  const counts = useMemo(() => {
    const open = MOCK_INBOX.filter(isVisible)
    return {
      all: open.length,
      approval: open.filter((i) => i.kind === 'approval').length,
      reconcile: open.filter((i) => i.kind === 'reconcile').length,
      notice: open.filter((i) => i.kind === 'notice').length,
    }
  }, [itemState, now])

  // J / K keyboard navigation (ignored while typing in a form control).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return
      const key = e.key.toLowerCase()
      if (key !== 'j' && key !== 'k') return
      if (visibleIds.length === 0) return
      e.preventDefault()
      const idx = activeId ? visibleIds.indexOf(activeId) : -1
      const nextIdx = key === 'j' ? Math.min(idx + 1, visibleIds.length - 1) : Math.max(idx - 1, 0)
      setSelectedId(visibleIds[nextIdx] ?? visibleIds[0] ?? null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visibleIds, activeId])

  if (!mock) {
    return (
      <FailClosedNotice
        testId="inbox-workspace"
        title="收件箱等待控制面数据"
        description="严格 Fail-Closed 实时模式：未展示任何模拟审批、对账或通知条目。"
      />
    )
  }

  return (
    <section
      data-testid="inbox-workspace"
      aria-label="注意力分诊收件箱"
      className={`flex flex-col gap-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" aria-label="分诊筛选" className="flex flex-wrap items-center gap-2">
          {INBOX_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              data-testid={`inbox-tab-${t.id}`}
              onClick={() => setTab(t.id)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                tab === t.id ? 'bg-selected text-brand' : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <span>{t.label}</span>
              <span className="font-mono text-[11px] text-muted-foreground">{counts[t.id]}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Keycap>J</Keycap>
          <Keycap>K</Keycap>
          <span>上下选择</span>
        </div>
      </div>

      {lastAction ? (
        <p
          role="status"
          data-testid="inbox-action-log"
          className="rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs text-foreground"
        >
          <Check className="mr-1.5 inline h-3.5 w-3.5 text-success" aria-hidden="true" />
          {lastAction}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Card
            title="分诊队列"
            subtitle={`${visible.length} 条待处理 · 已处理 ${Object.values(itemState).filter((s) => s.resolution).length} 条`}
            bodyClassName="flex flex-col gap-2"
          >
            {visible.length === 0 ? (
              <div
                data-testid="inbox-empty"
                className="flex flex-col items-center gap-2 rounded-md border border-dashed border-hairline bg-surface-sunken px-4 py-8 text-center text-xs text-muted-foreground"
              >
                <Bell className="h-5 w-5" aria-hidden="true" />
                <span>当前筛选下没有待处理条目</span>
              </div>
            ) : null}
            <ul role="listbox" aria-label="待处理条目" className="flex flex-col gap-2">
              {visible.map((item) => {
                const selected = item.id === activeId
                return (
                  <li
                    key={item.id}
                    role="option"
                    aria-selected={selected}
                    data-testid={`inbox-item-${item.id}`}
                    data-kind={item.kind}
                    onClick={() => setSelectedId(item.id)}
                    className={`flex cursor-pointer flex-col gap-2 rounded-md border px-3 py-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      selected ? 'border-brand/40 bg-selected' : 'border-hairline bg-surface-raised hover:bg-control-hover'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className={`text-xs font-medium ${item.severity === 'high' ? 'text-attention' : 'text-foreground'}`}>
                          {item.title}
                        </span>
                        <span className="text-[11px] text-muted-foreground">{item.source} · {formatStamp(item.received_at)}</span>
                      </div>
                      <StatusPill status={KIND_BADGE[item.kind].status} label={KIND_BADGE[item.kind].label} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {item.kind === 'approval' ? (
                        <>
                          <button
                            type="button"
                            data-testid={`inbox-approve-${item.id}`}
                            onClick={(e) => { e.stopPropagation(); resolveItem(item, 'approved') }}
                            className={btnPrimaryClass}
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>批准</span>
                          </button>
                          <button
                            type="button"
                            data-testid={`inbox-reject-${item.id}`}
                            onClick={(e) => { e.stopPropagation(); resolveItem(item, 'rejected') }}
                            className={btnDangerClass}
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>拒绝</span>
                          </button>
                        </>
                      ) : null}
                      {item.kind === 'reconcile' ? (
                        <button
                          type="button"
                          data-testid={`inbox-reconcile-${item.id}`}
                          onClick={(e) => { e.stopPropagation(); resolveItem(item, 'reconciled') }}
                          className={btnPrimaryClass}
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>对账</span>
                        </button>
                      ) : null}
                      {item.kind === 'notice' ? (
                        <button
                          type="button"
                          data-testid={`inbox-read-${item.id}`}
                          onClick={(e) => { e.stopPropagation(); resolveItem(item, 'read') }}
                          className={btnGhostClass}
                        >
                          <span>标为已读</span>
                        </button>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
            {snoozed.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2 text-xs text-muted-foreground">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                <span data-testid="inbox-snoozed-count">已暂缓 {snoozed.length} 条</span>
                {snoozed.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`inbox-unsnooze-${item.id}`}
                    onClick={() => unsnoozeItem(item)}
                    className="rounded-md bg-control px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    恢复 {item.id}
                  </button>
                ))}
              </div>
            ) : null}
          </Card>
        </div>

        <div className="lg:col-span-5">
          <Card
            title="证据预览"
            subtitle={activeItem ? <span data-testid="inbox-selected-title">{activeItem.title}</span> : '未选择条目'}
            right={activeItem ? <StatusPill status={KIND_BADGE[activeItem.kind].status} label={KIND_BADGE[activeItem.kind].label} /> : undefined}
            bodyClassName="flex flex-col gap-3"
          >
            {activeItem ? (
              <>
                <p className="text-xs text-foreground">{activeItem.detail}</p>
                <dl data-testid="inbox-evidence-preview" className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-sunken p-3">
                  {activeItem.evidence.map((line) => (
                    <div key={line.label} data-testid="inbox-evidence-line" className="grid grid-cols-[7rem_1fr] gap-2 text-xs">
                      <dt className="text-muted-foreground">{line.label}</dt>
                      <dd className="break-all font-mono text-foreground">
                        <ScreenShareMask>{line.value}</ScreenShareMask>
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium text-muted-foreground">暂缓（Snooze）</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {SNOOZE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`inbox-snooze-${preset.id}`}
                        onClick={() => snoozeItem(activeItem, preset.id)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Clock className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-hairline bg-surface-sunken px-4 py-8 text-center text-xs text-muted-foreground">
                <Siren className="h-5 w-5" aria-hidden="true" />
                <span>选择一条条目以查看内联证据</span>
              </div>
            )}
          </Card>
        </div>
      </div>
    </section>
  )
}
