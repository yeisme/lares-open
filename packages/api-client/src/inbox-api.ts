import type { OmnichannelInboxChannel, OmnichannelInboxItem, OmnichannelInboxStatus } from '@pa/contracts'
import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'
import { transportFailure, type TransportResult } from './transport-result'

/** 二期后端：主管家 / 常驻 Bot / 结果收件箱 / 应用内通知 / Bot 生命周期 / 团队概览。旧控制面 404，调用方按 unavailable 处理 */
export type BotLifecycle = 'active' | 'idle' | 'stale' | 'archived'
export const BOT_LIFECYCLES: readonly BotLifecycle[] = ['active', 'idle', 'stale', 'archived']

export interface ResidentConfig {
  enabled: boolean
  interval_minutes: number
  prompt: string
  last_run_at?: string
  last_run_ref?: string
  updated_at: string
}

export interface BotLifecycleRow {
  bot_ref: string
  display_name: string
  job?: string
  runtime_ref: string
  resident: ResidentConfig | null
  archived_at: string | null
  last_active_at: string
  lifecycle: BotLifecycle
  success_rate: number | null
  runs_30d: number
}
export interface BotLifecycleList {
  bots: BotLifecycleRow[]
  counts: Record<BotLifecycle, number>
}

export type InboxKind = 'run_result' | 'artifact' | 'approval' | 'todo_review' | 'stage_gate' | 'check_failed' | 'budget'
export type InboxSeverity = 'info' | 'success' | 'warning' | 'critical'
export interface InboxItem {
  item_id: string
  kind: InboxKind
  title: string
  summary: string
  severity: InboxSeverity
  read: boolean
  needs_decision: boolean
  bot_ref?: string
  run_ref?: string
  team_ref?: string
  routine_ref?: string
  staged_run_ref?: string
  target?: string
  url?: string
  created_at: string
}
export interface InboxList {
  items: InboxItem[]
  unread: number
  by_kind: Partial<Record<InboxKind, number>>
  total: number
}
export interface InboxMarkResult {
  marked: number
  skipped: Array<{ item_id: string; reason: string }>
}

export type OmnichannelInboxAction = 'settle' | 'snooze' | 'reply' | 'convert-to-task' | 'dispatch-agent'

export interface OmnichannelInboxQuery {
  channel?: OmnichannelInboxChannel
  status?: OmnichannelInboxStatus
  limit?: number
}

export interface OmnichannelInboxActionResult {
  item?: OmnichannelInboxItem
  [key: string]: unknown
}

export interface ServerNotice {
  notification_id: string
  category: string
  severity?: InboxSeverity
  title: string
  redacted_preview?: string
  read_at?: string
  bot_ref?: string
  run_ref?: string
  url?: string
  created_at?: string
  updated_at: string
}
export interface NoticeList {
  notices: ServerNotice[]
  unread: number
  total: number
}

export interface TeamMemberVitals {
  member_ref: string
  kind: string
  role: string
  lifecycle?: BotLifecycle
  last_active_at?: string
  success_rate?: number | null
}
export interface TeamOverviewRow {
  team_ref: string
  display_name: string
  state: string
  members: Array<{ member_ref: string; role: string }>
  member_vitals: TeamMemberVitals[]
  health: { active_members: number; stale_members: number; avg_success_rate: number | null; last_active_at: string | null }
}
export interface TeamOverviewQuery {
  state?: string
  lifecycle?: BotLifecycle
  role?: string
  min_success_rate?: number
  sort?: 'activity' | 'success' | 'name' | 'members'
}
export interface RecommendCandidate {
  bot_ref: string
  display_name: string
  job?: string
  score: number
  reasons: string[]
  lifecycle: BotLifecycle
  success_rate: number | null
}

const newIdempotencyKey = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ui-${crypto.randomUUID()}`
  }
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export class InboxApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
/** 旧控制面没有这些路由（404/405/501）或连不上：界面隐藏入口，不报错 */
export const isUnsupported = (e: unknown): boolean => e instanceof InboxApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

export interface InboxTransport {
  setStewardBot(botRef: string | null): Promise<{ steward_bot_ref: string | null }>
  stewardBotRef(): Promise<string | null>
  inbox(q?: { state?: 'unread' | 'all'; kind?: InboxKind; limit?: number }): Promise<InboxList>
  markInbox(input: { itemIds?: string[]; all?: boolean; read?: boolean }): Promise<InboxMarkResult>
  notices(q?: { unreadOnly?: boolean; limit?: number }): Promise<NoticeList>
  markNotices(input: { ids?: string[]; all?: boolean; read?: boolean }): Promise<{ marked: number }>
  setResident(botRef: string, patch: Partial<Pick<ResidentConfig, 'enabled' | 'interval_minutes' | 'prompt'>>): Promise<void>
  removeResident(botRef: string): Promise<void>
  runResidentNow(botRef: string): Promise<{ run_ref: string }>
  archiveBot(botRef: string): Promise<void>
  restoreBot(botRef: string): Promise<void>
  botLifecycle(q?: { lifecycle?: BotLifecycle; sort?: 'activity' | 'success' | 'name' }): Promise<BotLifecycleList>
  teamsOverview(q?: TeamOverviewQuery): Promise<TeamOverviewRow[]>
  recommend(q: { teamRef?: string; role?: string; q?: string; limit?: number }): Promise<RecommendCandidate[]>
  fetchOmnichannelInbox(q?: OmnichannelInboxQuery): Promise<TransportResult<OmnichannelInboxItem[]>>
  postInboxAction<T = OmnichannelInboxActionResult>(
    id: string,
    action: OmnichannelInboxAction,
    body?: Record<string, unknown>,
  ): Promise<TransportResult<T>>
}

const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const ts = Date.parse(headerValue)
  if (Number.isFinite(ts)) return Math.max(0, ts - Date.now())
  return undefined
}

function isOmnichannelInboxItemLike(value: unknown): value is OmnichannelInboxItem {
  return Boolean(value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string')
}

export class HttpInboxTransport implements InboxTransport {
  constructor(
    private readonly baseUrl = '',
    private readonly fetchImpl?: typeof fetch,
  ) {}

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const doFetch = this.fetchImpl ?? fetch
    let res: Response
    try {
      res = await doFetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'X-User-Ref': getDevUserRef(), ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new InboxApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new InboxApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }

  private async callResult<T>(
    path: string,
    init: { method?: string; body?: unknown; fallbackError: string },
    parse: (raw: unknown, status: number) => TransportResult<T>,
  ): Promise<TransportResult<T>> {
    const doFetch = this.fetchImpl ?? fetch
    const method = init.method ?? 'GET'
    let res: Response
    try {
      res = await doFetch(`${this.baseUrl}${path}`, {
        method,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch (err) {
      return transportFailure({
        tone: 'unknown',
        code: 'network_unavailable',
        message: err instanceof Error && err.message ? err.message : '连不上服务器。',
      })
    }

    const rawText = await res.text().catch(() => '')
    let parsedJson: unknown = undefined
    let jsonValid = false
    if (rawText) {
      try {
        parsedJson = JSON.parse(rawText)
        jsonValid = true
      } catch {
        jsonValid = false
      }
    }

    if (!res.ok) {
      const rec = jsonValid && parsedJson && typeof parsedJson === 'object' ? (parsedJson as Record<string, unknown>) : undefined
      const errObj = rec?.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : undefined
      const code =
        (typeof errObj?.code === 'string' && errObj.code) ||
        (typeof rec?.code === 'string' && rec.code) ||
        (typeof rec?.error === 'string' && rec.error) ||
        (res.status === 409
          ? 'conflict'
          : res.status === 429
            ? 'rate_limited'
            : res.status >= 500
              ? 'internal_error'
              : 'request_failed')
      const message =
        (typeof errObj?.message === 'string' && errObj.message) ||
        (typeof rec?.message === 'string' && rec.message) ||
        (typeof rec?.error === 'string' && rec.error) ||
        rawText ||
        res.statusText ||
        `${init.fallbackError} (${res.status})`
      const unknown =
        res.status === 0 ||
        code === 'reconcile_required' ||
        code === 'unknown' ||
        res.status === 408 ||
        res.status === 504
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'))
      return transportFailure({
        tone: unknown ? 'unknown' : 'error',
        code,
        message,
        http_status: res.status,
        ...(retryAfterMs !== undefined ? { retry_after_ms: retryAfterMs } : {}),
      })
    }

    if (!jsonValid) {
      return transportFailure({
        tone: 'error',
        code: 'invalid_response',
        message: '收件箱返回了无法识别的数据（非法 JSON）',
        http_status: res.status,
      })
    }

    return parse(parsedJson, res.status)
  }

  private bot = (ref: string) => `/v1/bots/${encodeURIComponent(ref)}`

  setStewardBot(botRef: string | null) {
    return this.call<{ steward_bot_ref: string | null }>('/v1/steward/bot', { method: 'PUT', body: { bot_ref: botRef } })
  }
  async stewardBotRef() {
    const r = await this.call<{ steward_bot_ref?: string | null }>('/v1/steward')
    return r.steward_bot_ref ?? null
  }
  inbox(q: { state?: 'unread' | 'all'; kind?: InboxKind; limit?: number } = {}) {
    return this.call<InboxList>(`/v1/inbox${qs(q)}`)
  }
  markInbox(i: { itemIds?: string[]; all?: boolean; read?: boolean }) {
    return this.call<InboxMarkResult>('/v1/inbox/read', { method: 'POST', body: { item_ids: i.itemIds, all: i.all, read: i.read } })
  }
  notices(q: { unreadOnly?: boolean; limit?: number } = {}) {
    return this.call<NoticeList>(`/v1/notices${qs({ unread_only: q.unreadOnly, limit: q.limit })}`)
  }
  markNotices(i: { ids?: string[]; all?: boolean; read?: boolean }) {
    return this.call<{ marked: number }>('/v1/notices/read', { method: 'POST', body: i })
  }
  async setResident(botRef: string, patch: Partial<Pick<ResidentConfig, 'enabled' | 'interval_minutes' | 'prompt'>>) {
    await this.call(`${this.bot(botRef)}/resident`, { method: 'PUT', body: patch })
  }
  async removeResident(botRef: string) {
    await this.call(`${this.bot(botRef)}/resident`, { method: 'DELETE' })
  }
  runResidentNow(botRef: string) {
    return this.call<{ run_ref: string }>(`${this.bot(botRef)}/resident/run`, { method: 'POST', body: {} })
  }
  async archiveBot(botRef: string) {
    await this.call(`${this.bot(botRef)}/archive`, { method: 'POST', body: {} })
  }
  async restoreBot(botRef: string) {
    await this.call(`${this.bot(botRef)}/restore`, { method: 'POST', body: {} })
  }
  botLifecycle(q: { lifecycle?: BotLifecycle; sort?: 'activity' | 'success' | 'name' } = {}) {
    return this.call<BotLifecycleList>(`/v1/bot-lifecycle${qs(q)}`)
  }
  async teamsOverview(q: TeamOverviewQuery = {}) {
    const r = await this.call<{ teams?: TeamOverviewRow[] }>(`/v1/teams/overview${qs({ ...q })}`)
    return Array.isArray(r.teams) ? r.teams : []
  }
  async recommend(q: { teamRef?: string; role?: string; q?: string; limit?: number }) {
    const r = await this.call<{ candidates?: RecommendCandidate[] }>(`/v1/teams/recommend${qs({ team_ref: q.teamRef, role: q.role, q: q.q, limit: q.limit })}`)
    return Array.isArray(r.candidates) ? r.candidates : []
  }
  fetchOmnichannelInbox(q: OmnichannelInboxQuery = {}): Promise<TransportResult<OmnichannelInboxItem[]>> {
    return this.callResult(
      `/v1/inbox${qs({ channel: q.channel, status: q.status, limit: q.limit })}`,
      { method: 'GET', fallbackError: '收件箱接口返回错误' },
      (raw, status) => {
        const list = Array.isArray(raw)
          ? raw
          : raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
            ? (raw as { items: unknown[] }).items
            : null
        if (!list || !list.every(isOmnichannelInboxItemLike)) {
          return transportFailure({
            tone: 'error',
            code: 'invalid_response',
            message: '收件箱返回了无法识别的数据（缺少 items）',
            http_status: status,
          })
        }
        return { ok: true, data: list }
      },
    )
  }
  postInboxAction<T = OmnichannelInboxActionResult>(
    id: string,
    action: OmnichannelInboxAction,
    body: Record<string, unknown> = {},
  ): Promise<TransportResult<T>> {
    return this.callResult(
      `/v1/inbox/${encodeURIComponent(id)}/${action}`,
      { method: 'POST', body, fallbackError: '操作失败' },
      (raw, status) => {
        if (!raw || typeof raw !== 'object') {
          return transportFailure({
            tone: 'error',
            code: 'invalid_response',
            message: '操作响应格式无效',
            http_status: status,
          })
        }
        return { ok: true, data: raw as T }
      },
    )
  }
}

export function createInboxTransport(opts: { baseUrl?: string; fetch?: typeof fetch } = {}): InboxTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpInboxTransport(baseUrl, opts.fetch)
}
