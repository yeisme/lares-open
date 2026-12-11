import type { LucideIcon } from 'lucide-react'
import { Bot, Cpu, FolderKanban, Inbox, Plug, Settings } from 'lucide-react'
import { appStore, type ContextDrawerState, type NavId } from '../app/app-store'
import { getControlPlaneStream } from '../app/control-plane-stream'
import { runLiveBootstrap } from '../app/live-bootstrap'
import { toast } from '../primitives/toast-store'

/** Shell-level keyboard overlays; at most one is open at a time. */
export type ShellOverlay = 'command-palette' | 'shortcut-guide' | null

export interface ShellNavSpec {
  id: NavId
  label: string
  /** Extra fuzzy-match text for the command palette. */
  keywords: string
  Icon: LucideIcon
}

export const SHELL_NAV_SPECS: readonly ShellNavSpec[] = [
  { id: 'inbox', label: '收件箱', keywords: 'inbox attention triage 待处理 审批', Icon: Inbox },
  { id: 'bots', label: 'Bots', keywords: 'bots bot 个人助理 例程 记忆', Icon: Bot },
  { id: 'agents', label: 'Agents', keywords: 'agents herdr swarm 子代理 会话', Icon: Cpu },
  { id: 'connectors', label: '连接器', keywords: 'connectors mcp channels webhook 通道', Icon: Plug },
  { id: 'assets', label: '资产库', keywords: 'assets library 文档 媒体 证据', Icon: FolderKanban },
  { id: 'system', label: '系统', keywords: 'system settings 控制面 节点 安全', Icon: Settings },
]

/** The `I` inspector drawer shown next to the stage. */
export const INSPECTOR_DRAWER: ContextDrawerState = {
  id: 'stage-inspector',
  title: '控制面检查器',
  subtitle: 'GET /v1/ui/events',
  kind: 'inspector',
}

export function toggleInspectorDrawer(): void {
  appStore.toggleDrawer(INSPECTOR_DRAWER)
}

export function toggleShellDensity(): void {
  const next = appStore.getSnapshot().density === 'compact' ? 'comfortable' : 'compact'
  appStore.setDensity(next)
}

/** Opens the /btw side sheet; the orchestration store is loaded on demand so the shell chunk stays lean. */
export function openBtwSheet(): void {
  void import('../features/orchestration/subagent-store').then((module) => {
    module.subagentStore.setBtwOpen(true)
  })
}

export function reconnectControlPlane(): void {
  getControlPlaneStream().reconcileAndRestart(true)
  void runLiveBootstrap()
  toast.info('已请求重新对账并重连控制面', {
    description: 'Fail-Closed：不会自动重试任何副作用命令。',
  })
}
