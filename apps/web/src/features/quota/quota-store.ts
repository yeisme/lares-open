import { useSyncExternalStore } from 'react'
import {
  AGENT_RUNTIME_IDS,
  NativeAgentQuotaSnapshotSchema,
  supportsNativeSwarm,
  type AgentRuntimeId,
  type NativeAgentQuotaItem,
  type NativeAgentQuotaSnapshot,
} from '@pa/contracts'
import {
  apiRequest,
  isExplicitMockMode,
  type ApiErrorView,
  type TransportResult,
} from '../../app/api-transport'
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
  /** User-selected window view; `both` renders primary and secondary side by side. */
  windowMode: QuotaWindowMode
  /** Alert threshold in percent (70..95). Rows at/above it render an alert badge. */
  alertThresholdPct: number
  /** True when the current snapshot came from the explicit ?mode=mock dataset. */
  fromMock: boolean
}

export const QUOTA_WINDOW_MODES = ['5h', '7d', 'both'] as const
export type QuotaWindowMode = (typeof QUOTA_WINDOW_MODES)[number]

export const QUOTA_ALERT_THRESHOLD_MIN = 70
export const QUOTA_ALERT_THRESHOLD_MAX = 95
export const QUOTA_ALERT_THRESHOLD_STEP = 5

export function clampQuotaAlertThreshold(pct: number): number {
  if (!Number.isFinite(pct)) return 80
  return Math.min(QUOTA_ALERT_THRESHOLD_MAX, Math.max(QUOTA_ALERT_THRESHOLD_MIN, Math.round(pct / QUOTA_ALERT_THRESHOLD_STEP) * QUOTA_ALERT_THRESHOLD_STEP))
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
    windowMode: 'both',
    alertThresholdPct: 80,
    fromMock: false,
  }
}

/**
 * Rich explicit-mock dataset: realistic measured 5h/7d windows for some runtimes and honest
 * `measurement_state: 'unknown'` for others — proving "unknown is never rendered as zero".
 * Only ever served when the URL explicitly carries ?mode=mock.
 */
export function buildMockQuotaSnapshot(nowMs = Date.now()): NativeAgentQuotaSnapshot {
  const base = (runtime: AgentRuntimeId, display_name: string, machine_ref: string, account_label: string): NativeAgentQuotaItem => ({
    runtime,
    display_name,
    machine_ref,
    account_label,
    supports_swarm: supportsNativeSwarm(runtime),
    primary_window_label: '5h window',
    primary_used_pct: 0,
    measurement_state: 'unknown',
    secondary_summary: '',
    today_tokens: 0,
    source: 'native_probe',
  })

  return {
    schema: 'lares.agent_quota.v1',
    generated_at: new Date(nowMs).toISOString(),
    items: [
      {
        ...base('agy', 'Antigravity', 'local', 'owner'),
        primary_used_pct: 62,
        measurement_state: 'measured',
        resets_at: new Date(nowMs + 2 * 60 * 60_000 + 15 * 60_000).toISOString(),
        secondary_summary: '7d 41% · 3d 4h 后重置',
        today_tokens: 91200,
      },
      {
        ...base('kimi', 'Kimi Code', 'node-gpu', 'kimi-dev'),
        primary_used_pct: 88,
        measurement_state: 'measured',
        resets_at: new Date(nowMs + 55 * 60_000).toISOString(),
        secondary_summary: '7d 73% · 2d 6h 后重置',
        today_tokens: 214000,
        source: 'session_counter',
      },
      {
        ...base('claude_code', 'Claude Code', 'local', 'claude-pro'),
        primary_used_pct: 46,
        measurement_state: 'measured',
        resets_at: new Date(nowMs + 3 * 60 * 60_000 + 40 * 60_000).toISOString(),
        secondary_summary: '7d 58% · 4d 1h 后重置',
        today_tokens: 64800,
      },
      {
        ...base('codex', 'Codex', 'local', 'owner@local'),
        // Probe reachable but no reading yet -> unknown (NEVER 0%).
        measurement_state: 'unknown',
      },
      {
        ...base('pi', 'Pi', 'local', ''),
        measurement_state: 'unknown',
        source: 'local_runtime',
      },
      {
        ...base('gemini', 'Gemini CLI', 'local', ''),
        primary_used_pct: 23,
        measurement_state: 'estimated',
        secondary_summary: '7d 估算 19%',
        today_tokens: 18300,
      },
      {
        ...base('ollama', 'Ollama', 'node-gpu', ''),
        measurement_state: 'unknown',
        source: 'local_runtime',
      },
    ],
  }
}

/** Parses the secondary_summary "7d NN%" prefix so the 7d window can show a real percentage. */
export function parseSecondaryWindowPct(summary: string): number | null {
  const match = /^7d\s+(?:估算\s+)?(\d{1,3})%/.exec(summary.trim())
  if (!match) return null
  const val = Number(match[1])
  return Number.isFinite(val) && val >= 0 && val <= 100 ? val : null
}

export interface QuotaExportRow {
  runtime: string
  display_name: string
  machine_ref: string
  account_label: string
  supports_native_swarm: boolean
  window: string
  used_pct: string | number
  measurement_state: QuotaRowModel['measurement_state']
  resets_at: string
  today_tokens: number
  source: string
  alert: boolean
}

/**
 * Flattens rows into export records (one per window that has a reading; unknown rows emit a
 * single record with `used_pct: 'unknown'`). Alert flags honour the current threshold.
 */
export function buildQuotaExportRows(
  items: readonly QuotaRowModel[],
  options: { windowMode: QuotaWindowMode; alertThresholdPct: number },
): QuotaExportRow[] {
  const rows: QuotaExportRow[] = []
  const push = (item: QuotaRowModel, window: string, used: number | null, state: QuotaRowModel['measurement_state']) => {
    rows.push({
      runtime: item.runtime,
      display_name: item.display_name,
      machine_ref: item.machine_ref,
      account_label: item.account_label,
      supports_native_swarm: item.supports_swarm,
      window,
      used_pct: used === null ? 'unknown' : used,
      measurement_state: state,
      resets_at: item.resets_at ?? '',
      today_tokens: window === '5h' ? item.today_tokens : 0,
      source: item.source,
      alert: used !== null && used >= options.alertThresholdPct,
    })
  }

  for (const item of items) {
    const want5h = options.windowMode !== '7d'
    const want7d = options.windowMode !== '5h'
    const sec7d = parseSecondaryWindowPct(item.secondary_summary)
    const isUnknown = item.measurement_state === 'unknown'

    if (isUnknown) {
      push(item, want5h ? '5h' : '7d', null, 'unknown')
      continue
    }
    if (want5h) push(item, '5h', Math.round(item.primary_used_pct), item.measurement_state)
    if (want7d) push(item, '7d', sec7d, sec7d === null ? 'unknown' : 'estimated')
  }
  return rows
}

function csvEscape(value: string | number | boolean): string {
  const s = String(value)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function quotaRowsToCsv(rows: readonly QuotaExportRow[]): string {
  const header: Array<keyof QuotaExportRow> = [
    'runtime',
    'display_name',
    'machine_ref',
    'account_label',
    'supports_native_swarm',
    'window',
    'used_pct',
    'measurement_state',
    'resets_at',
    'today_tokens',
    'source',
    'alert',
  ]
  const lines = [header.join(',')]
  for (const row of rows) {
    lines.push(header.map((key) => csvEscape(row[key])).join(','))
  }
  return lines.join('\n')
}

export function quotaRowsToJson(rows: readonly QuotaExportRow[], generatedAt: string | null): string {
  return JSON.stringify(
    {
      schema: 'lares.agent_quota_export.v1',
      generated_at: generatedAt,
      exported_at: new Date().toISOString(),
      rows,
    },
    null,
    2,
  )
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

  async refresh(options: { fetchImpl?: typeof fetch; signal?: AbortSignal; search?: string } = {}): Promise<TransportResult<NativeAgentQuotaSnapshot>> {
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
        fromMock: false,
      }))
      return res
    }

    // Strictly Fail-Closed: only an explicit ?mode=mock may fall back to the mock dataset.
    if (isExplicitMockMode(options.search)) {
      const mock = buildMockQuotaSnapshot()
      this.setState((prev) => ({
        ...prev,
        items: projectSevenAgentQuotaRows(mock.items),
        generatedAt: mock.generated_at,
        loading: false,
        error: null,
        hasLoaded: true,
        fromMock: true,
      }))
      return { ok: true, data: mock, status: 200 }
    }

    this.setState((prev) => ({
      ...prev,
      loading: false,
      error: res.error,
      hasLoaded: true,
      fromMock: false,
    }))
    return res
  }

  setWindowMode(mode: QuotaWindowMode): void {
    this.setState((prev) => (prev.windowMode === mode ? prev : { ...prev, windowMode: mode }))
  }

  setAlertThreshold(pct: number): void {
    const next = clampQuotaAlertThreshold(pct)
    this.setState((prev) =>
      prev.alertThresholdPct === next ? prev : { ...prev, alertThresholdPct: next },
    )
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
