import { Moon, Rows3, Rows4, Search, Sun } from 'lucide-react'
import { appStore, useAppState } from '../app/app-store'
import { navigateTo } from '../app/router'
import { IconButton } from '../primitives'
import { SHELL_NAV_SPECS, toggleShellDensity } from './shell-actions'

export interface LeftCapsuleProps {
  /** Opens the `⌘K` command palette; omit when the capsule is rendered outside the shell. */
  onOpenCommandPalette?: () => void
}

export function LeftCapsule({ onOpenCommandPalette }: LeftCapsuleProps = {}) {
  const activeNav = useAppState((s) => s.activeNav)
  const surface = useAppState((s) => s.surface)
  const shellMode = useAppState((s) => s.shellMode)
  const theme = useAppState((s) => s.theme)
  const density = useAppState((s) => s.density)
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
      className="fixed top-0 left-4 z-40 flex h-10 max-w-[calc(50vw-32px)] items-center gap-0.5 rounded-full border border-hairline bg-card/95 px-1.5 shadow-shell-capsule backdrop-blur-shell-glass"
    >
      <div className="flex items-center gap-0.5">
        {SHELL_NAV_SPECS.map(({ id, label, Icon }) => {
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
          className={`h-6 rounded-full px-2 text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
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
          className={`h-6 rounded-full px-2 text-[11px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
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
        data-testid="command-palette-trigger"
        label="命令面板"
        title="命令面板 ⌘K"
        size="sm"
        className="rounded-full"
        aria-keyshortcuts="Meta+K"
        onClick={() => onOpenCommandPalette?.()}
      >
        <Search className="h-3.5 w-3.5" aria-hidden="true" />
      </IconButton>

      <IconButton
        data-testid="density-toggle"
        label={density === 'compact' ? '切换为舒适密度' : '切换为紧凑密度'}
        title={density === 'compact' ? '当前：紧凑密度' : '当前：舒适密度'}
        size="sm"
        className="rounded-full"
        aria-pressed={density === 'comfortable'}
        onClick={toggleShellDensity}
      >
        {density === 'compact' ? (
          <Rows4 className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Rows3 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </IconButton>

      <IconButton
        data-testid="theme-toggle"
        label={theme === 'dark' ? '切换浅色主题' : '切换深色石墨主题'}
        size="sm"
        className="rounded-full"
        aria-pressed={theme === 'dark'}
        aria-keyshortcuts="T"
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
