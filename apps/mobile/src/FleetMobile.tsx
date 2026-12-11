/**
 * Lares Fleet on the phone: a read-only machine/thread overview (390px, touch targets >= 44px).
 *
 * Props-driven like the other mobile surfaces: the host app fetches `/v1/fleet` and `/v1/fleet/quota`
 * and passes them in. Nothing here dispatches, types into a terminal or moves a thread — the
 * phone only watches. Threads waiting on the user become `Needs You` rows (`fleetNeedsYouItems`)
 * so they share the existing answer / reconcile flow. When `locked`, thread titles and project
 * names collapse to a neutral label (they often quote the prompt).
 * Only semantic Tailwind utility class names are used (no hex colors, no CSS files).
 */
import type { FleetMachine, FleetOverview, FleetQuotaAttentionItem, FleetThread, MachineState } from '@pa/contracts'
import type { NeedsYouItem } from './MobileCompanionApp'

const card = 'flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 text-foreground'
const row = 'flex min-h-11 w-full items-center gap-3 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm'

const STATE_LABEL: Record<MachineState, string> = {
  connecting: '连接中',
  installing: '安装中',
  connected: '在线',
  degraded: '不稳定',
  offline: '离线',
  updating: '更新中',
  drain_timeout: '等待更新',
  error: '出错',
}
const STATE_DOT: Record<MachineState, string> = {
  connecting: 'bg-muted-foreground',
  installing: 'bg-muted-foreground',
  connected: 'bg-success',
  degraded: 'bg-warning',
  offline: 'bg-muted-foreground',
  updating: 'bg-muted-foreground',
  drain_timeout: 'bg-warning',
  error: 'bg-destructive',
}
const STATUS_LABEL: Record<FleetThread['status'], string> = {
  running: '在跑',
  needs_you: '等你',
  reported: '已汇报',
  settled: '已收下',
  idle: '空闲',
  stopped: '已停',
  moved: '已迁走',
  unknown: '未知',
}
const WINDOW_LABEL: Record<FleetQuotaAttentionItem['kind'], string> = { burst_5h: '5 小时', daily: '每日', weekly: '每周', monthly: '每月', credits: '余额' }
const HIDDEN_TITLE = '线程（锁屏已隐藏）'
const SHOWN_THREADS = 5

/** Threads waiting on the user, as `Needs You` rows (kind `question`), newest first. */
export function fleetNeedsYouItems(overview: FleetOverview, locked = false): NeedsYouItem[] {
  const label = (m?: FleetMachine) => (m ? ` · ${m.label}` : '')
  const machines = new Map(overview.machines.map((m) => [m.machine_ref, m]))
  return overview.threads
    .filter((t) => t.status === 'needs_you')
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map((t) => ({
      item_id: `fleet:${t.thread_ref}`,
      kind: 'question' as const,
      title: `${locked ? HIDDEN_TITLE : t.title}${label(machines.get(t.machine_ref))}`,
      updated_at: t.updated_at,
      // an unobservable thread's state is not known; never let the phone act on it blindly
      ...(t.observability === 'observability_disconnected' ? { status: 'unknown' } : {}),
    }))
}

export function MobileFleetCard({
  overview,
  quotaItems = [],
  locked = false,
  onOpenThread,
  readonlySnapshot,
}: {
  overview: FleetOverview | null
  quotaItems?: readonly FleetQuotaAttentionItem[]
  locked?: boolean
  /** Opens the read-only transcript for a thread; omit to render rows as plain text. */
  onOpenThread?: (threadRef: string) => void
  readonlySnapshot?: { threadRef: string; text: string } | null
}) {
  if (!overview) {
    return (
      <section className={card} data-testid="mobile-fleet" aria-label="机群">
        <h2 className="text-base font-semibold">机群</h2>
        <p className="text-sm text-muted-foreground">连不上机群，稍后再看。</p>
      </section>
    )
  }
  const { counts } = overview
  const top = overview.threads.filter((t) => t.status === 'needs_you' || t.status === 'running').slice(0, SHOWN_THREADS)
  const machines = new Map(overview.machines.map((m) => [m.machine_ref, m]))
  return (
    <section className={card} data-testid="mobile-fleet" aria-label="机群">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">机群</h2>
        <span className="text-xs text-muted-foreground">只看，不操作</span>
      </div>
      <p className="text-sm" data-testid="mobile-fleet-sentence">
        {counts.running} 个线程在跑，{counts.needs_you} 个等你，{counts.machines_connected}/{counts.machines} 台机器在线。
      </p>

      {quotaItems.length ? (
        <ul className="flex flex-col gap-1 rounded-xl bg-muted p-3 text-xs" aria-label="快满的配额" data-testid="mobile-fleet-quota">
          {quotaItems.slice(0, 3).map((q) => (
            <li key={`${q.machine_ref ?? ''}:${q.account_label}:${q.kind}`} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">
                {q.account_label} · {WINDOW_LABEL[q.kind]}
              </span>
              <span className={q.used_pct >= 95 ? 'shrink-0 font-semibold text-destructive' : 'shrink-0 font-semibold text-warning'}>{Math.round(q.used_pct)}%</span>
            </li>
          ))}
        </ul>
      ) : null}

      {top.length ? (
        <ul className="flex flex-col gap-2" aria-label="在跑和等你的线程" data-testid="mobile-fleet-threads">
          {top.map((t) => {
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{locked ? HIDDEN_TITLE : t.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {machines.get(t.machine_ref)?.label ?? t.machine_ref} · {t.runtime}
                    {!locked && t.project ? ` · ${t.project}` : ''}
                  </span>
                </span>
                <span className={t.status === 'needs_you' ? 'shrink-0 text-xs font-semibold text-warning' : 'shrink-0 text-xs text-muted-foreground'}>{STATUS_LABEL[t.status]}</span>
              </>
            )
            return (
              <li key={t.thread_ref} data-testid={`mobile-fleet-thread-${t.thread_ref}`}>
                {onOpenThread ? (
                  <button type="button" className={row} onClick={() => onOpenThread(t.thread_ref)}>
                    {body}
                  </button>
                ) : (
                  <div className={row}>{body}</div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">现在没有在跑或等你的线程。</p>
      )}

      <ul className="flex flex-col gap-1" aria-label="机器" data-testid="mobile-fleet-machines">
        {overview.machines.map((m) => (
          <li key={m.machine_ref} className="flex min-h-11 items-center gap-2 text-sm">
            <span className={`size-2 shrink-0 rounded-full ${STATE_DOT[m.state]}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{m.label}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {STATE_LABEL[m.state]} · {m.counts.running} 在跑
            </span>
          </li>
        ))}
      </ul>

      {readonlySnapshot && !locked ? (
        <div className="rounded-xl bg-muted p-3" data-testid="mobile-fleet-snapshot">
          <p className="mb-1 text-xs font-medium text-muted-foreground">只读终端快照 · {readonlySnapshot.threadRef}</p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-foreground">
            {readonlySnapshot.text}
          </pre>
        </div>
      ) : null}
    </section>
  )
}
