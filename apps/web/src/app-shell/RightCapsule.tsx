import { useEffect, useState } from 'react'
import {
  Code2,
  FileText,
  Gauge,
  GitBranch,
  Image,
  Network,
  Server,
  TerminalSquare,
  Wrench,
} from 'lucide-react'
import { useAppState, type ToolId } from '../app/app-store'
import { navigateTo } from '../app/router'
import type { ViewportTier } from './useViewportTier'

export interface ToolSpec {
  id: ToolId
  label: string
  shortLabel: string
  Icon: typeof TerminalSquare
}

export const WORKSPACE_TOOL_SPECS: readonly ToolSpec[] = [
  { id: 'herdr', label: 'Herdr 终端会话', shortLabel: 'Herdr', Icon: TerminalSquare },
  { id: 'swarm', label: 'Swarm 协作面板', shortLabel: 'Swarm', Icon: Network },
  { id: 'quota', label: 'Agent 配额监控', shortLabel: '配额', Icon: Gauge },
  { id: 'machines', label: '多机节点管理', shortLabel: '节点', Icon: Server },
  { id: 'ide', label: '只读代码审阅', shortLabel: 'IDE', Icon: Code2 },
  { id: 'git', label: 'Git 变更与分支', shortLabel: 'Git', Icon: GitBranch },
  { id: 'studio', label: '文档工作室', shortLabel: '文档', Icon: FileText },
  { id: 'media', label: '媒体审阅台', shortLabel: '媒体', Icon: Image },
]

export interface RightCapsuleProps {
  tier: ViewportTier
}

export function RightCapsule({ tier }: RightCapsuleProps) {
  const activeTool = useAppState((s) => s.activeTool)
  const surface = useAppState((s) => s.surface)
  const [popoverOpen, setPopoverOpen] = useState(false)

  useEffect(() => {
    if (!popoverOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopoverOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [popoverOpen])

  if (tier === 'tablet') {
    return (
      <div
        data-testid="capsule-right"
        className="fixed top-0 right-4 z-40 flex h-10 items-center rounded-full border border-hairline bg-card/95 px-1 shadow-hud-float backdrop-blur-sm"
      >
        <button
          type="button"
          data-testid="capsule-right-tools-trigger"
          aria-expanded={popoverOpen}
          aria-label="打开工作区工具"
          onClick={() => setPopoverOpen((v) => !v)}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            popoverOpen
              ? 'bg-selected text-brand'
              : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
          }`}
        >
          <Wrench className="h-4 w-4" aria-hidden="true" />
        </button>

        {popoverOpen ? (
          <div
            data-testid="tools-popover"
            role="menu"
            aria-label="工作区工具菜单"
            className="fixed top-12 right-4 z-50 grid w-64 grid-cols-2 gap-1 rounded-lg border border-hairline bg-card p-2 shadow-hud-lift"
          >
            {WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }) => {
              const isActive = surface.kind === 'tool' && activeTool === id
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  data-testid={`tool-${id}`}
                  aria-label={label}
                  onClick={() => {
                    navigateTo({ kind: 'tool', tool: id })
                    setPopoverOpen(false)
                  }}
                  className={`flex items-center gap-2 rounded-md px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isActive
                      ? 'bg-selected text-brand ring-1 ring-brand/40'
                      : 'text-foreground hover:bg-control-hover'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{shortLabel}</span>
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div
      data-testid="capsule-right"
      role="toolbar"
      aria-label="工作区工具胶囊"
      className="fixed top-0 right-4 z-40 flex h-10 max-w-[min(440px,calc(50vw-32px))] items-center gap-0.5 rounded-full border border-hairline bg-card/95 px-1.5 shadow-hud-float backdrop-blur-sm"
    >
      {WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }) => {
        const isActive = surface.kind === 'tool' && activeTool === id
        return (
          <button
            key={id}
            type="button"
            data-testid={`tool-${id}`}
            title={label}
            aria-label={label}
            aria-pressed={isActive}
            onClick={() => navigateTo({ kind: 'tool', tool: id })}
            className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              isActive
                ? 'bg-surface-raised px-2.5 text-xs font-medium text-foreground ring-1 ring-brand'
                : 'w-8 text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            <Icon
              className={`h-4 w-4 shrink-0 ${isActive ? 'text-brand' : ''}`}
              aria-hidden="true"
            />
            {isActive ? <span className="whitespace-nowrap">{shortLabel}</span> : null}
          </button>
        )
      })}
    </div>
  )
}
