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
import { ActionMenu, type ActionMenuItem } from '../primitives'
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

/** `⌘1..⌘8` hint for the Nth tool. */
function toolShortcut(index: number): string {
  return `⌘${index + 1}`
}

export function RightCapsule({ tier }: RightCapsuleProps) {
  const activeTool = useAppState((s) => s.activeTool)
  const surface = useAppState((s) => s.surface)

  if (tier === 'tablet') {
    const menuItems: ActionMenuItem[] = WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }, index) => ({
      id,
      label: shortLabel,
      ariaLabel: label,
      testId: `tool-${id}`,
      icon: <Icon className="h-3.5 w-3.5" aria-hidden="true" />,
      shortcut: toolShortcut(index),
      onSelect: () => navigateTo({ kind: 'tool', tool: id }),
    }))

    return (
      <div
        data-testid="capsule-right"
        className="fixed top-0 right-4 z-40 flex h-10 items-center rounded-full border border-hairline bg-card/95 px-1 shadow-shell-capsule backdrop-blur-shell-glass"
      >
        <ActionMenu
          align="end"
          ariaLabel="工作区工具菜单"
          menuTestId="tools-popover"
          items={menuItems}
          className="[&>[role=menu]]:grid [&>[role=menu]]:w-64 [&>[role=menu]]:grid-cols-2 [&>[role=menu]]:gap-1"
          trigger={(triggerProps) => (
            <button
              type="button"
              data-testid="capsule-right-tools-trigger"
              aria-label="打开工作区工具"
              {...triggerProps}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
                triggerProps['aria-expanded']
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <Wrench className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        />
      </div>
    )
  }

  return (
    <div
      data-testid="capsule-right"
      role="toolbar"
      aria-label="工作区工具胶囊"
      className="fixed top-0 right-4 z-40 flex h-10 max-w-[calc(50vw-32px)] items-center gap-0.5 rounded-full border border-hairline bg-card/95 px-1.5 shadow-shell-capsule backdrop-blur-shell-glass"
    >
      {WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }, index) => {
        const isActive = surface.kind === 'tool' && activeTool === id
        return (
          <button
            key={id}
            type="button"
            data-testid={`tool-${id}`}
            title={`${label} ${toolShortcut(index)}`}
            aria-label={label}
            aria-pressed={isActive}
            aria-keyshortcuts={`Meta+${index + 1}`}
            onClick={() => navigateTo({ kind: 'tool', tool: id })}
            className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none ${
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
