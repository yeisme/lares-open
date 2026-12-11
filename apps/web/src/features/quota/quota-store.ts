import { useSyncExternalStore } from 'react'
import {
  AGENT_RUNTIME_IDS,
  NativeAgentQuotaSnapshotSchema,
  supportsNativeSwarm,
  type AgentRuntimeId,
  type NativeAgentQuotaItem,
  type NativeAgentQuotaSnapshot,
} from '@pa/contracts'
import { apiRequest, type ApiErrorView, type TransportResult } from '../../app/api-transport'
import type { MiraBootstrapQuotaItem } from '../../app/app-store'

export const QUOTA_AGENTS_ENDPOINT = '/quota/agents'

const RUNTIME_DISPLAY_NAMES: Record<AgentRuntimeId, string> = {
  agy: 'Antigravity',
  kimi: 'Kimi Code',
  claude_code: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
  gemini: 'Gemini CLI',
  ollama: 'Ollama',
}

export interface QuotaRowModel {
  runtime: AgentRuntimeId
  display_name: string
  machine_ref: string
  account_label: string
  /** Capability-honest: strictly true ONLY for agy and kimi. */
  supports_swarm: boolean
  primary_window_label: string
  primary_used_pct: number
  measurement_state: 'measured' | 'estimated' | 'unknown'
  resets_at?: string
  secondary_summary: string
  today_tokens: number
  source: 'native_probe' | 'session_counter' | 'local_runtime'
}

export interface QuotaStoreState {
  items: readonly QuotaRowModel[]
  generatedAt: string | null
  loading: boolean
  error: ApiErrorView | null
  hasLoaded: boolean
}

function normalizeSource(source: string | undefined): QuotaRowModel['source'] {
  if (source === 'session_counter' || source === 'local_runtime') {
    return source
  }
  return 'native_probe'
}

function createUnknownRow(runtime: AgentRuntimeId): QuotaRowModel {
  return {
    runtime,
    display_name: RUNTIME_DISPLAY_NAMES[runtime],
    machine_ref: 'local',
    account_label: '',
    supports_swarm: supportsNativeSwarm(runtime),
    primary_window_label: '',
    primary_used_pct: 0,
    measurement_state: 'unknown',
    secondary_summary: '',
    today_tokens: 0,
    source: 'native_probe',
  }
}

/**
 * Projects any quota payload into strictly 7 rows in exact AGENT_RUNTIME_IDS order:
 * ['agy', 'kimi', 'claude_code', 'codex', 'pi', 'gemini', 'ollama'].
 * Missing runtimes are filled with measurement_state: 'unknown' (never treated as 0% measured).
 */
export function projectSevenAgentQuotaRows(
  rawItems: readonly (NativeAgentQuotaItem | MiraBootstrapQuotaItem)[] = [],
): QuotaRowModel[] {
  const byRuntime = new Map<AgentRuntimeId, NativeAgentQuotaItem | MiraBootstrapQuotaItem>()
  for (const item of rawItems) {
    if ((AGENT_RUNTIME_IDS as readonly string[]).includes(item.runtime)) {
      byRuntime.set(item.runtime as AgentRuntimeId, item)
    }
  }

  return AGENT_RUNTIME_IDS.map((runtime) => {
    const raw = byRuntime.get(runtime)
    if (!raw) return createUnknownRow(runtime)

    const pct =
      typeof raw.primary_used_pct === 'number' && Number.isFinite(raw.primary_used_pct)
        ? Math.min(100, Math.max(0, raw.primary_used_pct))
        : 0
    const measurementState =
      raw.primary_used_pct === null || raw.primary_used_pct === undefined
        ? 'unknown'
        : (raw.measurement_state ?? 'unknown')

    return {
      runtime,
      display_name: raw.display_name || RUNTIME_DISPLAY_NAMES[runtime],
      machine_ref: raw.machine_ref || 'local',
      account_label: raw.account_label ?? '',
      // Enforce contract invariant: only agy and kimi have Native Swarm.
      supports_swarm: supportsNativeSwarm(runtime),
      primary_window_label: raw.primary_window_label ?? '',
      primary_used_pct: pct,
      measurement_state: measurementState,
      resets_at: raw.resets_at,
      secondary_summary: raw.secondary_summary ?? '',
      today_tokens: raw.today_tokens ?? 0,
      source: normalizeSource(raw.source),
    }
  })
}

export function formatResetCountdown(resetsAt: string | undefined, nowMs: number = Date.now()): string {
  if (!resetsAt) return '—'
  const targetMs = Date.parse(resetsAt)
  if (!Number.isFinite(targetMs)) return '—'
  const diffMs = targetMs - nowMs
  if (diffMs <= 0) return '已重置'

  const totalMinutes = Math.ceil(diffMs / 60_000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60

  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function createInitialQuotaState(): QuotaStoreState {
  return {
    items: projectSevenAgentQuotaRows([]),
    generatedAt: null,
    loading: false,
    error: null,
    hasLoaded: false,
  }
}

class QuotaStore {
  private state: QuotaStoreState = createInitialQuotaState()
  private listeners = new Set<() => void>()

  getSnapshot = (): QuotaStoreState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(updater: (prev: QuotaStoreState) => QuotaStoreState): void {
    const next = updater(this.state)
    if (Object.is(next, this.state)) return
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  hydrateFromSnapshot(snapshot: {
    generated_at: string
    items: readonly (NativeAgentQuotaItem | MiraBootstrapQuotaItem)[]
  }): void {
    this.setState((prev) => ({
      ...prev,
      items: projectSevenAgentQuotaRows(snapshot.items),
      generatedAt: snapshot.generated_at,
      loading: false,
      error: null,
      hasLoaded: true,
    }))
  }

  async refresh(options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}): Promise<TransportResult<NativeAgentQuotaSnapshot>> {
    this.setState((prev) => ({ ...prev, loading: true, error: null }))

    const res = await apiRequest<NativeAgentQuotaSnapshot>(QUOTA_AGENTS_ENDPOINT, {
      method: 'GET',
      schema: NativeAgentQuotaSnapshotSchema,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    })

    if (res.ok) {
      this.setState((prev) => ({
        ...prev,
        items: projectSevenAgentQuotaRows(res.data.items),
        generatedAt: res.data.generated_at,
        loading: false,
        error: null,
        hasLoaded: true,
      }))
      return res
    }

    this.setState((prev) => ({
      ...prev,
      loading: false,
      error: res.error,
      hasLoaded: true,
    }))
    return res
  }

  resetForTests(): void {
    this.state = createInitialQuotaState()
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const quotaStore = new QuotaStore()

export function useQuotaStore<T>(selector: (state: QuotaStoreState) => T): T {
  const snapshot = useSyncExternalStore(quotaStore.subscribe, quotaStore.getSnapshot, quotaStore.getSnapshot)
  return selector(snapshot)
}
