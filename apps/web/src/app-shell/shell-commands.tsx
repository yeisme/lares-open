import { useMemo } from 'react'
import {
  Activity,
  Component,
  Eye,
  EyeOff,
  Keyboard,
  Moon,
  PanelRight,
  RefreshCw,
  Rows3,
  Rows4,
  Sparkles,
  Sun,
  Workflow,
} from 'lucide-react'
import {
  appStore,
  useAppState,
  type ActiveSurface,
  type DensityMode,
  type ThemeMode,
} from '../app/app-store'
import { navigateTo } from '../app/router'
import type { CommandItem } from '../primitives/CommandPalette'
import { WORKSPACE_TOOL_SPECS } from './RightCapsule'
import {
  SHELL_NAV_SPECS,
  openBtwSheet,
  reconnectControlPlane,
  toggleInspectorDrawer,
  toggleShellDensity,
  type ShellOverlay,
} from './shell-actions'

export interface ShellCommandContext {
  theme: ThemeMode
  density: DensityMode
  masked: boolean
  surface: ActiveSurface
  onOverlayChange: (overlay: ShellOverlay) => void
}

/** Nav destinations, 8 tools, view toggles and quick actions as palette-ready commands. */
export function buildShellCommands(ctx: ShellCommandContext): CommandItem[] {
  const { theme, density, masked, surface, onOverlayChange } = ctx
  const dark = theme === 'dark'

  const navigation: CommandItem[] = SHELL_NAV_SPECS.map(({ id, label, keywords, Icon }) => ({
    id: `nav-${id}`,
    label: `前往 ${label}`,
    keywords,
    group: '导航',
    icon: <Icon className="h-3.5 w-3.5" aria-hidden="true" />,
    checked: surface.kind === 'nav' && surface.nav === id,
    checkedLabel: '当前',
    onSelect: () => navigateTo({ kind: 'nav', nav: id }),
  }))

  const tools: CommandItem[] = WORKSPACE_TOOL_SPECS.map(({ id, label, shortLabel, Icon }, index) => ({
    id: `tool-${id}`,
    label,
    keywords: `${id} ${shortLabel} tool 工具`,
    group: '工具',
    icon: <Icon className="h-3.5 w-3.5" aria-hidden="true" />,
    shortcut: `⌘${index + 1}`,
    checked: surface.kind === 'tool' && surface.tool === id,
    checkedLabel: '当前',
    onSelect: () => navigateTo({ kind: 'tool', tool: id }),
  }))

  const preferences: CommandItem[] = [
    {
      id: 'toggle-theme',
      label: dark ? '切换到浅色主题' : '切换到深色石墨主题',
      keywords: 'theme light dark 主题 浅色 深色 graphite',
      group: '偏好',
      icon: dark ? (
        <Sun className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Moon className="h-3.5 w-3.5" aria-hidden="true" />
      ),
      shortcut: 'T',
      checked: true,
      checkedLabel: dark ? '深色' : '浅色',
      onSelect: () => appStore.toggleTheme(),
    },
    {
      id: 'toggle-density',
      label: density === 'compact' ? '切换到舒适密度' : '切换到紧凑密度',
      keywords: 'density compact comfortable 密度 紧凑 舒适 行高',
      group: '偏好',
      icon:
        density === 'compact' ? (
          <Rows4 className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Rows3 className="h-3.5 w-3.5" aria-hidden="true" />
        ),
      checked: true,
      checkedLabel: density === 'compact' ? '紧凑' : '舒适',
      onSelect: toggleShellDensity,
    },
    {
      id: 'toggle-screen-mask',
      label: masked ? '关闭录屏遮罩' : '开启录屏遮罩',
      keywords: 'mask screenshare privacy 遮罩 录屏 隐私',
      group: '偏好',
      icon: masked ? (
        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
      ),
      checked: masked,
      onSelect: () => appStore.toggleScreenShareMask(),
    },
  ]

  const quickActions: CommandItem[] = [
    {
      id: 'open-btw',
      label: '/btw 旁路速问',
      keywords: 'btw ask question 速问 旁路',
      group: '快捷操作',
      icon: <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />,
      shortcut: '⌘/',
      onSelect: openBtwSheet,
    },
    {
      id: 'open-shortcut-guide',
      label: '快捷键速查表',
      keywords: 'shortcuts keyboard hotkeys 快捷键 键盘',
      group: '快捷操作',
      icon: <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />,
      shortcut: '?',
      onSelect: () => onOverlayChange('shortcut-guide'),
    },
    {
      id: 'toggle-inspector',
      label: '打开 / 关闭控制面检查器',
      keywords: 'inspector drawer events 检查器 抽屉',
      group: '快捷操作',
      icon: <PanelRight className="h-3.5 w-3.5" aria-hidden="true" />,
      shortcut: 'I',
      onSelect: toggleInspectorDrawer,
    },
    {
      id: 'reconnect-control-plane',
      label: '重新对账并重连控制面',
      keywords: 'reconnect reconcile 对账 重连 sse',
      group: '快捷操作',
      icon: <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />,
      onSelect: reconnectControlPlane,
    },
  ]

  const extensions: CommandItem[] = [
    {
      id: 'ext-playbooks',
      label: '打开 Playbooks / Goal / Cron 自动化工作室',
      keywords: 'playbooks goal plan dag cron evidence policy memory prompts 自动化 剧本 目标',
      group: '工作室扩展',
      icon: <Workflow className="h-3.5 w-3.5" aria-hidden="true" />,
      checked: surface.kind === 'ext' && surface.ext === 'playbooks',
      checkedLabel: '当前',
      onSelect: () => navigateTo({ kind: 'ext', ext: 'playbooks' }),
    },
    {
      id: 'ext-telemetry',
      label: '打开 Fleet 拓扑 / 端口隧道 / 审计与用量分析',
      keywords: 'telemetry topology tunnel port forward token analytics audit replay 遥测 拓扑 隧道 审计',
      group: '工作室扩展',
      icon: <Activity className="h-3.5 w-3.5" aria-hidden="true" />,
      checked: surface.kind === 'ext' && surface.ext === 'telemetry',
      checkedLabel: '当前',
      onSelect: () => navigateTo({ kind: 'ext', ext: 'telemetry' }),
    },
    {
      id: 'ext-components',
      label: '打开开源 Graphite 组件库画廊 (OSS Kit v2)',
      keywords: 'components storybook gallery kit primitives ui 组件库 画廊 原语',
      group: '工作室扩展',
      icon: <Component className="h-3.5 w-3.5" aria-hidden="true" />,
      checked: surface.kind === 'ext' && surface.ext === 'components',
      checkedLabel: '当前',
      onSelect: () => navigateTo({ kind: 'ext', ext: 'components' }),
    },
  ]

  return [...navigation, ...tools, ...extensions, ...preferences, ...quickActions]
}

/** Palette items derived from the live app store. `TOOL_IDS.length` must match the tool specs. */
export function useShellCommands(onOverlayChange: (overlay: ShellOverlay) => void): CommandItem[] {
  const theme = useAppState((s) => s.theme)
  const density = useAppState((s) => s.density)
  const masked = useAppState((s) => s.screenShareMasked)
  const surface = useAppState((s) => s.surface)

  return useMemo(
    () => buildShellCommands({ theme, density, masked, surface, onOverlayChange }),
    [theme, density, masked, surface, onOverlayChange],
  )
}
