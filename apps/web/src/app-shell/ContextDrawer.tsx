import { RefreshCw, X } from 'lucide-react'
import { appStore, useAppState } from '../app/app-store'
import { getControlPlaneStream } from '../app/control-plane-stream'
import { runLiveBootstrap } from '../app/live-bootstrap'
import { InlineError, ScreenShareMaskToggle, StatusPill } from '../primitives'
import type { ViewportTier } from './useViewportTier'

export interface ContextDrawerProps {
  tier: ViewportTier
}

export function ContextDrawer({ tier }: ContextDrawerProps) {
  const drawer = useAppState((s) => s.drawer)
  const connectionState = useAppState((s) => s.connectionState)
  const reconcileReason = useAppState((s) => s.reconcileReason)
  const lastSeq = useAppState((s) => s.lastSeq)
  const recentEvents = useAppState((s) => s.recentEvents)
  const bootstrapError = useAppState((s) => s.bootstrapError)
  const bootstrap = useAppState((s) => s.bootstrap)

  if (!drawer) return null

  const statusKind =
    connectionState === 'synced'
      ? 'done'
      : connectionState === 'reconcile_required'
        ? 'needs_you'
        : connectionState === 'unavailable'
          ? 'failed'
          : 'working'

  const containerClass =
    tier === 'mobile'
      ? 'fixed inset-x-0 bottom-0 z-50 flex max-h-[75vh] flex-col rounded-t-xl border-t border-hairline bg-card shadow-hud-lift pb-[env(safe-area-inset-bottom)]'
      : tier === 'tablet'
        ? 'fixed top-12 right-4 bottom-4 z-40 flex w-[min(360px,calc(100vw-32px))] flex-col rounded-lg border border-hairline bg-sidebar shadow-hud-lift'
        : 'flex h-[calc(100vh-40px)] w-[360px] flex-col border-l border-hairline bg-sidebar'

  return (
    <aside
      data-testid="context-drawer"
      aria-label={drawer.title}
      className={containerClass}
    >
      <header className="flex items-center justify-between border-b border-hairline px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">{drawer.title}</h2>
          {drawer.subtitle ? (
            <p className="truncate font-mono text-[11px] text-muted-foreground">{drawer.subtitle}</p>
          ) : null}
        </div>
        <button
          type="button"
          data-testid="close-context-drawer"
          aria-label="关闭上下文抽屉"
          onClick={() => appStore.closeDrawer()}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4 text-xs">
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
              {bootstrap?.workspace_root ?? '未连接'}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <ScreenShareMaskToggle />
          <button
            type="button"
            data-testid="drawer-reconcile-button"
            onClick={() => {
              getControlPlaneStream().reconcileAndRestart(true)
              void runLiveBootstrap()
            }}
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

        <div className="flex flex-col gap-1.5">
          <div className="text-muted-foreground">最近控制面事件（{recentEvents.length}）</div>
          {recentEvents.length === 0 ? (
            <div className="rounded-md border border-hairline bg-card p-3 text-muted-foreground">
              尚未收到实时事件帧。
            </div>
          ) : (
            <ul className="flex flex-col gap-1">
              {recentEvents.slice(0, 12).map((evt) => (
                <li
                  key={`${evt.seq}-${evt.event_id}`}
                  className="flex items-center justify-between rounded-md border border-hairline bg-card px-2.5 py-1.5 font-mono text-[11px]"
                >
                  <span className="truncate text-foreground">{evt.type}</span>
                  <span className="shrink-0 text-muted-foreground">#{evt.seq}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </aside>
  )
}
