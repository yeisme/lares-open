import { useSyncExternalStore } from 'react'
import type { ApiErrorView } from './api-transport'
import type { ConnectionState, ControlPlaneEvent } from './control-plane-stream'

export type ThemeMode = 'dark' | 'light'
export type DensityMode = 'compact' | 'comfortable'
export type ShellMode = 'bots' | 'herdr'

export const NAV_IDS = ['inbox', 'bots', 'agents', 'connectors', 'assets', 'system'] as const
export type NavId = (typeof NAV_IDS)[number]

export const TOOL_IDS = [
  'herdr',
  'swarm',
  'quota',
  'machines',
  'ide',
  'git',
  'studio',
  'media',
] as const
export type ToolId = (typeof TOOL_IDS)[number]

export const EXT_IDS = ['playbooks', 'telemetry', 'components'] as const
export type ExtId = (typeof EXT_IDS)[number]

export type ActiveSurface =
  | { kind: 'nav'; nav: NavId }
  | { kind: 'tool'; tool: ToolId }
  | { kind: 'ext'; ext: ExtId }
  | { kind: 'fleet' }

export interface ContextDrawerState {
  id: string
  title: string
  subtitle?: string
  kind: 'inspector' | 'reconcile' | 'directory' | 'tool_detail'
}

export interface MiraBootstrapGitSummary {
  branch?: string
  head_sha?: string
  ahead?: number
  behind?: number
  staged_count?: number
  unstaged_count?: number
  untracked_count?: number
  conflicted_count?: number
  worktree_count?: number
}

export interface MiraBootstrapQuotaItem {
  runtime: string
  display_name: string
  machine_ref: string
  account_label: string
  supports_swarm: boolean
  primary_window_label: string
  primary_used_pct: number | null
  measurement_state: 'measured' | 'estimated' | 'unknown'
  resets_at?: string
  secondary_summary: string
  today_tokens: number
  source: string
}

export interface MiraBootstrapSnapshot {
  schema: 'lares.mira_bootstrap.v1'
  generated_at: string
  workspace_root: string
  is_repository: boolean
  git_summary: MiraBootstrapGitSummary
  quota: {
    schema: 'lares.agent_quota.v1'
    generated_at: string
    items: MiraBootstrapQuotaItem[]
  }
  ssh_hosts: Array<{ alias: string; hostname?: string; user?: string; port?: number }>
  subagents: {
    total_sessions: number
    working: number
    tree: unknown[]
  }
  swarm_supported_runtimes: string[]
  worktree_leases: number
}

export interface AppState {
  theme: ThemeMode
  density: DensityMode
  shellMode: ShellMode
  activeNav: NavId
  activeTool: ToolId
  surface: ActiveSurface
  drawer: ContextDrawerState | null
  directoryPopoverNav: NavId | null
  screenShareMasked: boolean
  bootstrap: MiraBootstrapSnapshot | null
  bootstrapLoading: boolean
  bootstrapError: ApiErrorView | null
  connectionState: ConnectionState
  reconcileReason: string | null
  lastSeq: number
  recentEvents: readonly ControlPlaneEvent[]
}

const THEME_STORAGE_KEY = 'lares.web.theme'
const MAX_RECENT_EVENTS = 60

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark'
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // Ignore storage restriction
  }
  return 'dark'
}

export function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (theme === 'dark') {
    root.classList.add('dark')
  } else {
    root.classList.remove('dark')
  }
  root.setAttribute('data-theme', theme)
}

export function applyDensityToDocument(density: DensityMode): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-density', density)
}

function createInitialState(): AppState {
  return {
    theme: readInitialTheme(),
    density: 'compact',
    shellMode: 'herdr',
    activeNav: 'inbox',
    activeTool: 'herdr',
    surface: { kind: 'tool', tool: 'herdr' },
    drawer: null,
    directoryPopoverNav: null,
    screenShareMasked: false,
    bootstrap: null,
    bootstrapLoading: true,
    bootstrapError: null,
    connectionState: 'connecting',
    reconcileReason: null,
    lastSeq: 0,
    recentEvents: [],
  }
}

class AppStore {
  private state: AppState = createInitialState()
  private listeners = new Set<() => void>()

  getSnapshot = (): AppState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(updater: (prev: AppState) => AppState): void {
    const next = updater(this.state)
    if (Object.is(next, this.state)) return
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  setTheme(theme: ThemeMode): void {
    applyThemeToDocument(theme)
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, theme)
      } catch {
        // Ignore storage restriction
      }
    }
    this.setState((prev) => ({ ...prev, theme }))
  }

  toggleTheme(): void {
    this.setTheme(this.state.theme === 'dark' ? 'light' : 'dark')
  }

  setDensity(density: DensityMode): void {
    applyDensityToDocument(density)
    this.setState((prev) => ({ ...prev, density }))
  }

  setShellMode(shellMode: ShellMode): void {
    this.setState((prev) => ({
      ...prev,
      shellMode,
      surface: shellMode === 'herdr' ? { kind: 'tool', tool: prev.activeTool } : { kind: 'nav', nav: prev.activeNav },
      directoryPopoverNav: null,
    }))
  }

  selectNav(nav: NavId, togglePopover = false): void {
    this.setState((prev) => ({
      ...prev,
      activeNav: nav,
      surface: { kind: 'nav', nav },
      directoryPopoverNav: togglePopover
        ? prev.directoryPopoverNav === nav
          ? null
          : nav
        : null,
    }))
  }

  closeDirectoryPopover(): void {
    this.setState((prev) => (prev.directoryPopoverNav === null ? prev : { ...prev, directoryPopoverNav: null }))
  }

  selectTool(tool: ToolId): void {
    this.setState((prev) => ({
      ...prev,
      activeTool: tool,
      shellMode: 'herdr',
      surface: { kind: 'tool', tool },
      directoryPopoverNav: null,
    }))
  }

  selectExt(ext: ExtId): void {
    this.setState((prev) => ({
      ...prev,
      surface: { kind: 'ext', ext },
      directoryPopoverNav: null,
    }))
  }

  selectFleet(): void {
    this.setState((prev) => ({
      ...prev,
      surface: { kind: 'fleet' },
      directoryPopoverNav: null,
    }))
  }

  openDrawer(drawer: ContextDrawerState): void {
    // At most ONE ContextDrawer open at any time.
    this.setState((prev) => ({ ...prev, drawer, directoryPopoverNav: null }))
  }

  closeDrawer(): void {
    this.setState((prev) => (prev.drawer === null ? prev : { ...prev, drawer: null }))
  }

  toggleDrawer(drawer: ContextDrawerState): void {
    this.setState((prev) => ({
      ...prev,
      drawer: prev.drawer?.id === drawer.id ? null : drawer,
      directoryPopoverNav: null,
    }))
  }

  toggleScreenShareMask(): void {
    this.setState((prev) => ({ ...prev, screenShareMasked: !prev.screenShareMasked }))
  }

  setBootstrapLoading(): void {
    this.setState((prev) => ({ ...prev, bootstrapLoading: true }))
  }

  setBootstrapSuccess(snapshot: MiraBootstrapSnapshot): void {
    this.setState((prev) => ({
      ...prev,
      bootstrap: snapshot,
      bootstrapLoading: false,
      bootstrapError: null,
      connectionState:
        prev.connectionState === 'connecting' || prev.connectionState === 'connected_awaiting_snapshot'
          ? 'synced'
          : prev.connectionState,
    }))
  }

  setBootstrapError(error: ApiErrorView): void {
    this.setState((prev) => ({
      ...prev,
      bootstrapLoading: false,
      bootstrapError: error,
      connectionState:
        error.status === 423 || error.code === 'device_locked'
          ? 'reconcile_required'
          : 'unavailable',
      reconcileReason: error.status === 423 ? error.code : prev.reconcileReason,
    }))
  }

  setConnectionState(connectionState: ConnectionState, reason?: string, error?: ApiErrorView): void {
    this.setState((prev) => ({
      ...prev,
      connectionState,
      reconcileReason: connectionState === 'reconcile_required' ? (reason ?? 'reconcile_required') : null,
      bootstrapError: error ?? (connectionState === 'synced' ? null : prev.bootstrapError),
    }))
  }

  appendStreamEvents(events: readonly ControlPlaneEvent[], lastSeq: number): void {
    if (events.length === 0) return
    this.setState((prev) => {
      const merged = [...events, ...prev.recentEvents].slice(0, MAX_RECENT_EVENTS)
      return {
        ...prev,
        lastSeq: Math.max(prev.lastSeq, lastSeq),
        recentEvents: merged,
        connectionState: prev.connectionState === 'connected_awaiting_snapshot' ? 'synced' : prev.connectionState,
      }
    })
  }

  resetForTests(): void {
    this.state = createInitialState()
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const appStore = new AppStore()

export function useAppState<T>(selector: (state: AppState) => T): T {
  const snapshot = useSyncExternalStore(appStore.subscribe, appStore.getSnapshot, appStore.getSnapshot)
  return selector(snapshot)
}
