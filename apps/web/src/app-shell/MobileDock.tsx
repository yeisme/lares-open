import { useState } from 'react'
import {
  Bot,
  Cpu,
  FolderKanban,
  Inbox,
  Moon,
  Server,
  Sun,
  Wrench,
  X,
} from 'lucide-react'
import { appStore, useAppState } from '../app/app-store'
import { navigateTo } from '../app/router'
import { WORKSPACE_TOOL_SPECS } from './RightCapsule'

interface MobileDockItem {
  id: 'inbox' | 'bots' | 'agents' | 'assets' | 'nodes'
  label: string
  Icon: typeof Inbox
}

const MOBILE_DOCK_ITEMS: readonly MobileDockItem[] = [
  { id: 'inbox', label: '收件箱', Icon: Inbox },
  { id: 'bots', label: 'Bots', Icon: Bot },
  { id: 'agents', label: 'Agents', Icon: Cpu },
  { id: 'assets', label: '资产', Icon: FolderKanban },
  { id: 'nodes', label: '节点', Icon: Server },
]

export function MobileDock() {
  const surface = useAppState((s) => s.surface)
  const theme = useAppState((s) => s.theme)
  const connectionState = useAppState((s) => s.connectionState)
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false)

  const title =
    surface.kind === 'fleet'
      ? '多机节点（只读）'
      : surface.kind === 'tool'
        ? WORKSPACE_TOOL_SPECS.find((t) => t.id === surface.tool)?.label ?? surface.tool
        : surface.kind === 'ext'
          ? surface.ext.toUpperCase()
          : surface.nav.toUpperCase()

  const dotClass =
    connectionState === 'synced'
      ? 'bg-success'
      : connectionState === 'reconcile_required'
        ? 'bg-warning'
        : connectionState === 'unavailable'
          ? 'bg-destructive'
          : 'bg-info'

  return (
    <>
      <header
        data-testid="mobile-top-bar"
        className="fixed inset-x-0 top-0 z-40 flex h-12 items-center justify-between border-b border-hairline bg-card/95 px-3 backdrop-blur-sm"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
          <span className="truncate text-sm font-semibold text-foreground">{title}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="mobile-tools-trigger"
            aria-label="打开工具抽屉"
            onClick={() => setToolsSheetOpen(true)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Wrench className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid="mobile-theme-toggle"
            aria-label={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
            onClick={() => appStore.toggleTheme()}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <nav
        data-testid="mobile-dock"
        aria-label="移动端底部导航"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-hairline bg-card/95 px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] backdrop-blur-sm"
      >
        {MOBILE_DOCK_ITEMS.map(({ id, label, Icon }) => {
          const isActive =
            (id === 'nodes' && surface.kind === 'fleet') ||
            (id !== 'nodes' && surface.kind === 'nav' && surface.nav === id)

          return (
            <button
              key={id}
              type="button"
              data-testid={`mobile-nav-${id}`}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                if (id === 'nodes') {
                  navigateTo({ kind: 'fleet' })
                } else {
                  navigateTo({ kind: 'nav', nav: id })
                }
              }}
              className={`flex min-h-11 min-w-11 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isActive ? 'text-brand' : 'text-muted-foreground'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>

      {toolsSheetOpen ? (
        <div
          data-testid="mobile-bottom-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="工作区工具"
          className="fixed inset-0 z-50 flex flex-col justify-end bg-overlay"
        >
          <div className="rounded-t-xl border-t border-hairline bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-hud-lift">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold text-foreground">工作区工具</span>
              <button
                type="button"
                aria-label="关闭工具抽屉"
                onClick={() => setToolsSheetOpen(false)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-control-hover"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`tool-${id}`}
                  aria-label={label}
                  onClick={() => {
                    navigateTo({ kind: 'tool', tool: id })
                    setToolsSheetOpen(false)
                  }}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-hairline bg-surface-raised px-3 text-xs font-medium text-foreground"
                >
                  <Icon className="h-4 w-4 text-brand" aria-hidden="true" />
                  <span>{shortLabel}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
