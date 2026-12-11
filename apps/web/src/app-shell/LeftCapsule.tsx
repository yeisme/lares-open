import {
  Bot,
  Cpu,
  FolderKanban,
  Inbox,
  Moon,
  Plug,
  Settings,
  Sun,
} from 'lucide-react'
import { appStore, useAppState, type NavId } from '../app/app-store'
import { navigateTo } from '../app/router'
import { IconButton } from '../primitives'

interface NavSpec {
  id: NavId
  label: string
  Icon: typeof Inbox
}

const NAV_SPECS: readonly NavSpec[] = [
  { id: 'inbox', label: '收件箱', Icon: Inbox },
  { id: 'bots', label: 'Bots', Icon: Bot },
  { id: 'agents', label: 'Agents', Icon: Cpu },
  { id: 'connectors', label: '连接器', Icon: Plug },
  { id: 'assets', label: '资产库', Icon: FolderKanban },
  { id: 'system', label: '系统', Icon: Settings },
]

export function LeftCapsule() {
  const activeNav = useAppState((s) => s.activeNav)
  const surface = useAppState((s) => s.surface)
  const shellMode = useAppState((s) => s.shellMode)
  const theme = useAppState((s) => s.theme)
  const connectionState = useAppState((s) => s.connectionState)

  const dotClass =
    connectionState === 'synced'
      ? 'bg-success'
      : connectionState === 'reconcile_required'
        ? 'bg-warning'
        : connectionState === 'unavailable'
          ? 'bg-destructive'
          : 'bg-info'

  const dotLabel =
    connectionState === 'synced'
      ? '控制面已同步'
      : connectionState === 'reconcile_required'
        ? '需要重新对账'
        : connectionState === 'unavailable'
          ? '控制面不可用'
          : '正在连接控制面'

  return (
    <nav
      data-testid="capsule-left"
      aria-label="主导航胶囊"
      className="fixed top-0 left-4 z-40 flex h-10 max-w-[min(440px,calc(50vw-32px))] items-center gap-0.5 rounded-full border border-hairline bg-card/95 px-1.5 shadow-hud-float backdrop-blur-sm"
    >
      <div className="flex items-center gap-0.5">
        {NAV_SPECS.map(({ id, label, Icon }) => {
          const isActive = surface.kind === 'nav' && activeNav === id
          return (
            <IconButton
              key={id}
              data-testid={`nav-${id}`}
              label={label}
              active={isActive}
              onClick={() => {
                if (isActive) {
                  appStore.selectNav(id, true)
                } else {
                  navigateTo({ kind: 'nav', nav: id })
                  appStore.selectNav(id, true)
                }
              }}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </IconButton>
          )
        })}
      </div>

      <span className="mx-1 h-4 w-px shrink-0 bg-hairline" aria-hidden="true" />

      <div
        data-testid="shell-mode-switch"
        role="group"
        aria-label="工作模式切换"
        className="flex h-7 shrink-0 items-center rounded-full bg-surface-raised p-0.5"
      >
        <button
          type="button"
          data-testid="shell-mode-bots"
          aria-pressed={shellMode === 'bots'}
          onClick={() => {
            appStore.setShellMode('bots')
            navigateTo({ kind: 'nav', nav: activeNav })
          }}
          className={`h-6 rounded-full px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            shellMode === 'bots'
              ? 'bg-card text-foreground shadow-hud-control'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Bots
        </button>
        <button
          type="button"
          data-testid="shell-mode-herdr"
          aria-pressed={shellMode === 'herdr'}
          onClick={() => {
            appStore.setShellMode('herdr')
            navigateTo({ kind: 'tool', tool: appStore.getSnapshot().activeTool })
          }}
          className={`h-6 rounded-full px-2 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            shellMode === 'herdr'
              ? 'bg-selected text-brand shadow-hud-control'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          Herdr
        </button>
      </div>

      <span className="mx-1 h-4 w-px shrink-0 bg-hairline" aria-hidden="true" />

      <button
        type="button"
        data-testid="sync-status-dot"
        title={dotLabel}
        aria-label={dotLabel}
        onClick={() =>
          appStore.toggleDrawer({
            id: 'connection-inspector',
            title: '控制面连接与事件流',
            subtitle: 'GET /v1/ui/events',
            kind: 'reconcile',
          })
        }
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={`h-2 w-2 rounded-full ${dotClass}`} />
      </button>

      <IconButton
        data-testid="theme-toggle"
        label={theme === 'dark' ? '切换浅色主题' : '切换深色石墨主题'}
        size="sm"
        onClick={() => appStore.toggleTheme()}
      >
        {theme === 'dark' ? (
          <Sun className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Moon className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </IconButton>
    </nav>
  )
}
