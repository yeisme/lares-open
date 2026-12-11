import { defaultBaseUrl } from './orchestration-http'
import { normalizeBriefDeliveryList, type BriefDeliveryItem } from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/** 后端 /v1/steward/*：管家（模型设置 + 每日额度 + 晨报）。密钥只上传不回显，只拿到末四位 */
export interface StewardSettings {
  schema: 'lares.steward_settings.v1'
  enabled: boolean
  ready: boolean
  base_url: string
  model: string
  api_key_set: boolean
  api_key_source: 'settings' | 'env' | 'none'
  api_key_hint?: string
  daily_token_budget: number
  brief_enabled: boolean
  brief_time: string
  timezone: string
  nudges_enabled: boolean
  steward_bot_ref?: string
  revision: number
  updated_at: string
}

export interface StewardSpend {
  day: string
  used_tokens: number
  reserved_tokens: number
  /** 结果未知的调用按预留额计入，不当 0 */
  unknown_tokens: number
  calls: number
  estimated_calls: number
  unknown_calls: number
  failed_calls: number
  budget_tokens: number
  remaining_tokens: number
}

export interface StewardBrief {
  schema: 'lares.steward_brief.v1'
  brief_ref: string
  day: string
  trigger: 'scheduled' | 'manual'
  source: 'model' | 'template'
  fallback_reason?: string
  model?: string
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
  text: string
  facts: {
    overdue: Array<{ todo_ref: string; title: string; due_at: string }>
    due_today: Array<{ todo_ref: string; title: string; due_at: string }>
    high_priority: Array<{ todo_ref: string; title: string }>
    open_todos: number
    approvals_pending: number
    oldest_approval_hours?: number
    needs_you: number
    runs_completed_24h: number
    runs_failed_24h: number
  }
  message_ref?: string
  /** 后端锁屏投影：非空表示正文/事实已被服务端遮蔽 */
  redacted_preview?: string
  /** 晨报是否真的送到会话；旧后端没有这个字段 */
  delivered?: boolean
  delivered_at?: string
  /** 确认已送达（sent）的通道列表（如 ['chat', 'feishu']） */
  channels: string[]
  /** 可选多通道投递明细（含 sent / unknown / denied / skipped / suppressed / failed 与原因） */
  delivery?: BriefDeliveryItem[]
  created_at: string
}

/** GET /v1/steward/acceptance：逐天验收，rows 旧到新；null = 后端不知道，界面写「未知」 */
export interface StewardAcceptanceRow {
  date: string
  brief_delivered: boolean | null
  spend: { used_tokens: number; budget_tokens: number; unknown_tokens: number; unknown_count: number } | null
  unapproved_external_writes: number | null
}
export interface StewardAcceptance {
  schema: 'lares.steward_acceptance.v1'
  days: number
  /** 这天之前控制面没有审计记录 */
  audit_coverage_since: string
  rows: StewardAcceptanceRow[]
  generated_at: string
}

export interface StewardOverview {
  schema: 'lares.steward.v1'
  settings: StewardSettings
  steward_bot_ref: string | null
  spend_today: StewardSpend
  latest_brief: StewardBrief | null
  /** 设备是否处于锁屏隐私保护态（服务端投影） */
  device_locked?: boolean
  live_ready?: boolean
  last_verified_at?: string | null
  budget_remaining_tokens?: number | null
  budget_has_unknown?: boolean
}

export type StewardSettingsPatch = Partial<Pick<StewardSettings, 'enabled' | 'base_url' | 'model' | 'daily_token_budget' | 'brief_enabled' | 'brief_time' | 'timezone' | 'nudges_enabled'>> & {
  /** 留空不改；空字符串清除 */
  api_key?: string
}

export interface StewardTestResult {
  ok: boolean
  code?: string
  message: string
  latency_ms?: number
  reply_preview?: string
  verified_at?: string
  live_ready?: boolean
  last_verified_at?: string | null
  budget_remaining_tokens?: number | null
  budget_has_unknown?: boolean
  spend_today: StewardSpend
}

export class StewardApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface StewardTransport {
  overview(): Promise<StewardOverview>
  updateSettings(patch: StewardSettingsPatch, expectedRevision: number): Promise<StewardOverview>
  test(): Promise<StewardTestResult>
  generateBrief(idempotencyKey: string): Promise<StewardOverview & { brief: StewardBrief; replayed: boolean }>
  /** 最近几天的晨报，新到旧（验收面板用） */
  briefs(limit?: number): Promise<StewardBrief[]>
  /** 逐天验收；旧后端 404，调用方退回用晨报自己推 */
  acceptance(days?: number): Promise<StewardAcceptance>
}

function normalizeStewardBrief(raw: StewardBrief): StewardBrief {
  const delivery = normalizeBriefDeliveryList(raw.delivery)
  return {
    ...raw,
    channels: Array.isArray(raw.channels) ? raw.channels.filter((x): x is string => typeof x === 'string') : [],
    ...(delivery !== undefined ? { delivery } : {}),
  }
}

function normalizeStewardOverview(raw: StewardOverview): StewardOverview {
  return {
    ...raw,
    latest_brief: raw.latest_brief ? normalizeStewardBrief(raw.latest_brief) : null,
  }
}

export class HttpStewardTransport implements StewardTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new StewardApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new StewardApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }

  async overview() {
    return normalizeStewardOverview(await this.call<StewardOverview>('/v1/steward'))
  }
  async updateSettings(patch: StewardSettingsPatch, expectedRevision: number) {
    return normalizeStewardOverview(
      await this.call<StewardOverview>('/v1/steward/settings', { method: 'PUT', body: { ...patch, expected_revision: expectedRevision } }),
    )
  }
  test() {
    return this.call<StewardTestResult>('/v1/steward/test', { method: 'POST', body: {} })
  }
  acceptance(days = 7) {
    return this.call<StewardAcceptance>(`/v1/steward/acceptance?days=${days}`)
  }
  async briefs(limit = 7) {
    const r = await this.call<{ briefs?: StewardBrief[] }>(`/v1/steward/briefs?limit=${limit}`)
    return Array.isArray(r.briefs) ? r.briefs.map(normalizeStewardBrief) : []
  }
  async generateBrief(idempotencyKey: string) {
    const r = await this.call<StewardOverview & { brief: StewardBrief; replayed: boolean }>('/v1/steward/brief', {
      method: 'POST',
      body: {},
      headers: { 'Idempotency-Key': idempotencyKey },
    })
    return {
      ...normalizeStewardOverview(r),
      brief: normalizeStewardBrief(r.brief),
      replayed: Boolean(r.replayed),
    }
  }
}

export function createStewardTransport(opts: { baseUrl?: string } = {}): StewardTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpStewardTransport(baseUrl)
}
