import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'

/** 三期后端：Agent 主动设置的 pane / Agent 目录 / 用量统计 / 泳道。旧控制面 404，调用方按 unavailable 处理 */
export type AgentPaneKind = 'agent_markdown' | 'agent_table' | 'agent_chart' | 'agent_file_tree' | 'agent_webapp'
export type ThreadKind = 'bot' | 'team'

export interface AgentPane {
  schema?: string
  pane_id: string
  kind: AgentPaneKind
  title: string
  content: unknown
  pinned: boolean
  order: number
  state: 'active' | 'archived'
  revision: number
  updated_at: string
  set_by?: { kind: string; ref?: string }
}
export interface PaneLayoutInput {
  order?: string[]
  pinned?: string[]
  unpinned?: string[]
  archive?: string[]
}
export interface WorkspaceEntry {
  name: string
  path: string
  kind: 'dir' | 'file'
  artifact_kind?: string
  size?: number
  updated_at?: string
}
export interface WorkspaceListing {
  path: string
  entries: WorkspaceEntry[]
  truncated?: boolean
}
export interface WorkspaceFile {
  path: string
  readable: boolean
  content?: string
  artifact_kind?: string
  size?: number
  truncated?: boolean
}

export interface StatsBucket {
  input_tokens: number
  output_tokens: number
  cache_tokens: number
  reasoning_tokens: number
  cost_minor: number
  cost_unknown_entries?: number
  currency?: string
  runs: number
  completed: number
  failed: number
  success_rate: number | null
  active_ms: number
  queue_ms_avg: number | null
}
export interface StatsRollup {
  range: '7d' | '30d'
  since: string
  generated_at: string
  total: StatsBucket
  per_bot: Array<StatsBucket & { bot_ref: string; display_name?: string }>
  per_runtime: Array<StatsBucket & { runtime_kind: string }>
  daily: Array<StatsBucket & { day: string }>
}
export interface SwimlaneInterval {
  run_ref: string
  start: string
  end: string | null
  duration_ms: number
  status: string
  todo_ref?: string
  team_ref?: string
}
export interface SwimlaneLane {
  bot_ref: string
  display_name: string
  intervals: SwimlaneInterval[]
}
export interface Swimlane {
  from: string
  to: string
  lanes: SwimlaneLane[]
  truncated?: boolean
}

const newIdempotencyKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export class WorkspaceApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
export const isWorkspaceUnsupported = (e: unknown): boolean => e instanceof WorkspaceApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

export interface WorkspaceTransport {
  agentPanes(thread: { kind: ThreadKind; ref: string }, includeArchived?: boolean): Promise<AgentPane[]>
  setPaneLayout(thread: { kind: ThreadKind; ref: string }, layout: PaneLayoutInput): Promise<AgentPane[]>
  workspaceList(botRef: string, path?: string): Promise<WorkspaceListing>
  workspaceFile(botRef: string, path: string): Promise<WorkspaceFile>
  webappHtml(siteRef: string): Promise<string | null>
  statsRollup(range: '7d' | '30d'): Promise<StatsRollup>
  swimlane(q?: { from?: string; to?: string; botRef?: string }): Promise<Swimlane>
}

const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export class HttpWorkspaceTransport implements WorkspaceTransport {
  constructor(private readonly baseUrl = '') {}
  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'X-User-Ref': getDevUserRef(), ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new WorkspaceApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new WorkspaceApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }
  async agentPanes(t: { kind: ThreadKind; ref: string }, includeArchived = false) {
    const r = await this.call<{ panes?: AgentPane[] }>(`/v1/panes/agent${qs({ thread_kind: t.kind, thread_ref: t.ref, include_archived: includeArchived || undefined })}`)
    return Array.isArray(r.panes) ? r.panes : []
  }
  async setPaneLayout(t: { kind: ThreadKind; ref: string }, layout: PaneLayoutInput) {
    const r = await this.call<{ panes?: AgentPane[] }>('/v1/panes/agent/layout', { method: 'POST', body: { thread_kind: t.kind, thread_ref: t.ref, ...layout } })
    return Array.isArray(r.panes) ? r.panes : []
  }
  workspaceList(botRef: string, path = '') {
    return this.call<WorkspaceListing>(`/v1/panes/workspace/${encodeURIComponent(botRef)}${qs({ path })}`)
  }
  workspaceFile(botRef: string, path: string) {
    return this.call<WorkspaceFile>(`/v1/panes/workspace/${encodeURIComponent(botRef)}/file${qs({ path })}`)
  }
  async webappHtml(siteRef: string) {
    const r = await this.call<{ compiled_html?: string; site?: { compiled_html?: string } }>(`/v1/panes/webapps/${encodeURIComponent(siteRef)}`)
    return r.compiled_html ?? r.site?.compiled_html ?? null
  }
  statsRollup(range: '7d' | '30d') {
    return this.call<StatsRollup>(`/v1/stats/rollup${qs({ range })}`)
  }
  swimlane(q: { from?: string; to?: string; botRef?: string } = {}) {
    return this.call<Swimlane>(`/v1/stats/swimlane${qs({ from: q.from, to: q.to, bot_ref: q.botRef })}`)
  }
}

export function createWorkspaceTransport(opts: { baseUrl?: string } = {}): WorkspaceTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpWorkspaceTransport(baseUrl)
}
