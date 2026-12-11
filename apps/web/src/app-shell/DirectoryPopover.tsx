import { useEffect } from 'react'
import { FolderTree, X } from 'lucide-react'
import { appStore, useAppState, type NavId } from '../app/app-store'
import { navigateTo } from '../app/router'

interface DirectoryEntry {
  id: string
  label: string
  meta: string
}

const NAV_DIRECTORY_ITEMS: Record<NavId, readonly DirectoryEntry[]> = {
  inbox: [
    { id: 'tree-inbox-attention', label: '待你处理', meta: 'Attention' },
    { id: 'tree-inbox-approvals', label: '审批与确认', meta: 'Approvals' },
    { id: 'tree-inbox-settled', label: '已处理归档', meta: 'Settled' },
  ],
  bots: [
    { id: 'tree-bots-active', label: '运行中 Bot', meta: 'Active' },
    { id: 'tree-bots-routines', label: '定时任务与例程', meta: 'Routines' },
    { id: 'tree-bots-memory', label: '长期记忆与规则', meta: 'Memory' },
  ],
  agents: [
    { id: 'tree-agents-herdr', label: 'Herdr 会话列表', meta: 'Sessions' },
    { id: 'tree-agents-subagents', label: '子代理执行树', meta: 'Depth ≤ 2' },
    { id: 'tree-agents-swarm', label: 'Native Swarm', meta: 'agy / kimi' },
  ],
  connectors: [
    { id: 'tree-connectors-mcp', label: 'MCP 服务接入', meta: 'MCP' },
    { id: 'tree-connectors-channels', label: '外部通道与 Webhook', meta: 'Channels' },
  ],
  assets: [
    { id: 'tree-assets-docs', label: '文档与规范', meta: 'Docs' },
    { id: 'tree-assets-media', label: '媒体与标注', meta: 'Media' },
    { id: 'tree-assets-exports', label: '证据包导出', meta: 'Evidence' },
  ],
  system: [
    { id: 'tree-system-runtime', label: '控制面与 SSE 状态', meta: 'Control Plane' },
    { id: 'tree-system-security', label: '隐私遮罩与权限', meta: 'Owner Scope' },
    { id: 'tree-system-nodes', label: '多机节点 Fleet', meta: 'Nodes' },
  ],
}

export function DirectoryPopover() {
  const nav = useAppState((s) => s.directoryPopoverNav)

  useEffect(() => {
    if (!nav) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') appStore.closeDirectoryPopover()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [nav])

  if (!nav) return null

  const entries = NAV_DIRECTORY_ITEMS[nav]

  return (
    <div
      data-testid="directory-popover"
      role="dialog"
      aria-label="目录导航"
      className="fixed top-12 left-4 z-50 w-64 rounded-lg border border-hairline bg-card p-2 shadow-hud-lift"
    >
      <div className="flex items-center justify-between px-2 py-1.5">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <FolderTree className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="uppercase tracking-wider">{nav}</span>
        </span>
        <button
          type="button"
          aria-label="关闭目录弹出层"
          onClick={() => appStore.closeDirectoryPopover()}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-1 flex flex-col gap-0.5">
        {entries.map((entry) => (
          <button
            key={entry.id}
            type="button"
            data-testid={entry.id}
            onClick={() => {
              if (entry.id === 'tree-system-nodes') {
                navigateTo({ kind: 'fleet' })
              } else {
                navigateTo({ kind: 'nav', nav })
              }
              appStore.closeDirectoryPopover()
            }}
            className="flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>{entry.label}</span>
            <span className="font-mono text-[11px] text-muted-foreground">{entry.meta}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
