/**
 * 多通道通知契约与规范化投影（`lares.channels.v1` / `lares.channel_settings.v1` / `assistant.feishu_outbound.v1`）。
 *
 * 安全不变量：
 * - 密钥字段只允许 `*_hint` 形式（`••••` 或 `…末四位`），绝不在契约对象或归一化结果中保留明文凭据。
 * - 未知投递状态一律 fail-closed 归一化为 `unknown`（要求对账，禁止盲目重试）；
 *   未知通道健康状态 fail-closed 归一化为 `degraded`（绝不乐观归入 `ready`）。
 */

export const CHANNEL_SETTINGS_SCHEMA = 'lares.channel_settings.v1' as const
export const CHANNELS_OVERVIEW_SCHEMA = 'lares.channels.v1' as const
export const FEISHU_OUTBOUND_SCHEMA = 'assistant.feishu_outbound.v1' as const

export const CHANNEL_KINDS = ['in_app', 'web_push', 'feishu', 'webhook'] as const
export type ChannelKind = (typeof CHANNEL_KINDS)[number]

export const CHANNEL_EVENT_CATEGORIES = [
  'bot_reply',
  'approval',
  'run_terminal',
  'resident_result',
  'fleet_needs_you',
  'todo_review',
  'steward_brief',
  'steward_nudge',
] as const
export type ChannelEventCategory = (typeof CHANNEL_EVENT_CATEGORIES)[number]
export type ChannelEventToggles = Record<ChannelEventCategory, boolean>

export const CHANNEL_STATUS_STATES = [
  'ready',
  'disabled',
  'needs_setup',
  'degraded',
  'error',
  'blocked',
] as const
export type ChannelStatusState = (typeof CHANNEL_STATUS_STATES)[number]

export const CHANNEL_DELIVERY_STATUSES = [
  'sent',
  'failed',
  'unknown',
  'denied',
  'skipped',
  'suppressed',
] as const
export type ChannelDeliveryStatus = (typeof CHANNEL_DELIVERY_STATUSES)[number]

export type ChannelSecretSource = 'settings' | 'env' | 'none'

export interface ChannelQuietHours {
  enabled: boolean
  start_hour: number
  end_hour: number
  timezone: string
  bypass_quiet_for_urgent: boolean
}

export interface ChannelFeishuSettingsView {
  enabled: boolean
  app_id: string
  app_id_set: boolean
  app_secret_set: boolean
  app_secret_hint?: string
  app_secret_source: ChannelSecretSource
  user_identity_set: boolean
  user_identity_source: ChannelSecretSource
  default_chat_id: string
  base_url: string
  ready: boolean
}

export interface ChannelWebhookSettingsView {
  enabled: boolean
  url: string
  url_set: boolean
  secret_set: boolean
  secret_hint?: string
  ready: boolean
}

export interface ChannelSettingsView {
  schema: typeof CHANNEL_SETTINGS_SCHEMA
  quiet_hours: ChannelQuietHours
  events: ChannelEventToggles
  channels: {
    in_app: { enabled: boolean }
    web_push: { enabled: boolean }
    feishu: ChannelFeishuSettingsView
    webhook: ChannelWebhookSettingsView
  }
  revision: number
  updated_at: string
}

export interface ChannelStats24h {
  sent: number
  failed: number
  unknown: number
  skipped: number
}

export interface ChannelStatusItem {
  channel: ChannelKind
  display_name: string
  enabled: boolean
  configured: boolean
  state: ChannelStatusState
  detail: string
  last_attempt_at?: string
  last_delivered_at?: string
  last_error_code?: string
  stats_24h: ChannelStats24h
  meta?: Record<string, unknown>
}

export interface ChannelDeliveryRecord {
  delivery_id: string
  owner_ref: string
  channel: string
  event_type: string
  dedupe_key?: string
  status: ChannelDeliveryStatus
  reason?: string
  receipt_ref?: string
  reconcile_required?: boolean
  detail?: string
  created_at: string
}

export interface ChannelsOverview {
  schema: typeof CHANNELS_OVERVIEW_SCHEMA
  settings: ChannelSettingsView
  statuses: ChannelStatusItem[]
  recent_deliveries: ChannelDeliveryRecord[]
}

export interface ChannelTestResult {
  ok: boolean
  channel: ChannelKind
  status: ChannelDeliveryStatus
  detail: string
  delivery: ChannelDeliveryRecord
}

/** 管家晨报单通道投递明细（与服务端 `Brief.delivery` 对齐）。 */
export interface BriefDeliveryItem {
  channel: string
  status: ChannelDeliveryStatus
  reason?: string
}

export const FEISHU_OUTBOUND_ACTIONS = ['sendMessage', 'createTask', 'createCalendarEvent'] as const
export type FeishuOutboundAction = (typeof FEISHU_OUTBOUND_ACTIONS)[number]

export const FEISHU_IDENTITY_KINDS = ['bot_identity', 'user_identity'] as const
export type FeishuIdentityKind = (typeof FEISHU_IDENTITY_KINDS)[number]

export interface FeishuOutboundRequest {
  action: FeishuOutboundAction
  identity?: FeishuIdentityKind
  idempotency_key: string
  dry_run?: boolean
  chat_id?: string
  text?: string
  task?: { summary: string; due_at?: string }
  calendar?: { summary: string; starts_at: string; ends_at: string; attendee_refs?: string[] }
}

export type FeishuOutboundResult =
  | {
      schema: typeof FEISHU_OUTBOUND_SCHEMA
      status: 'sent'
      action: FeishuOutboundAction
      identity: FeishuIdentityKind
      receipt_ref: string
      receipt_digest: string
      replayed: boolean
    }
  | {
      schema: typeof FEISHU_OUTBOUND_SCHEMA
      status: 'dry_run'
      action: FeishuOutboundAction
      identity: FeishuIdentityKind
      required_identity: FeishuIdentityKind
      preview: { summary_line: string; steps: string[] }
    }
  | {
      schema: typeof FEISHU_OUTBOUND_SCHEMA
      status: 'unknown'
      action: FeishuOutboundAction
      identity: FeishuIdentityKind
      reconcile_required: true
      reconcile_reason: string
    }
  | {
      schema: typeof FEISHU_OUTBOUND_SCHEMA
      status: 'denied'
      action: FeishuOutboundAction
      identity: FeishuIdentityKind
      reason: string
    }

const DEFAULT_FEISHU_BASE_URL = 'https://open.feishu.cn'
const FORBIDDEN_META_KEY = /secret|token|password|private_key|api_key/i

function asRec(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

function clampHour(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  const n = Math.trunc(raw)
  return n >= 0 && n <= 23 ? n : fallback
}

function nonNegInt(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return fallback
  return Math.trunc(raw)
}

function parseSecretSource(raw: unknown): ChannelSecretSource {
  return raw === 'settings' || raw === 'env' ? raw : 'none'
}

/**
 * 脱敏 hint 规范化：只接受 `••••` 或 `…xxxx`（最多末 4 位）；
 * 若收到疑似未脱敏长串则强制折成 `…末四位` 或 `••••`，绝不透传明文。
 */
export function sanitizeSecretHint(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const t = raw.trim()
  if (!t) return undefined
  if (t === '••••') return t
  if (/^(?:…|\.\.\.)[^\s]{1,4}$/.test(t)) {
    const tail = t.startsWith('…') ? t.slice(1) : t.slice(3)
    return `…${tail}`
  }
  if (t.length <= 8) return '••••'
  return `…${t.slice(-4)}`
}

export function parseChannelKind(raw: unknown): ChannelKind | null {
  return typeof raw === 'string' && (CHANNEL_KINDS as readonly string[]).includes(raw) ? (raw as ChannelKind) : null
}

/** 未知通道状态 fail-closed 为 `degraded`，绝不归入 `ready`。 */
export function parseChannelStatusState(raw: unknown): ChannelStatusState {
  if (typeof raw === 'string' && (CHANNEL_STATUS_STATES as readonly string[]).includes(raw)) {
    return raw as ChannelStatusState
  }
  return 'degraded'
}

/** 未知投递状态 fail-closed 为 `unknown`（只能对账，不可盲目重试）。 */
export function parseChannelDeliveryStatus(raw: unknown): ChannelDeliveryStatus {
  if (typeof raw === 'string' && (CHANNEL_DELIVERY_STATUSES as readonly string[]).includes(raw)) {
    return raw as ChannelDeliveryStatus
  }
  return 'unknown'
}

function scrubMeta(raw: unknown): Record<string, unknown> | undefined {
  const obj = asRec(raw)
  const entries = Object.entries(obj).filter(([k, v]) => {
    if (FORBIDDEN_META_KEY.test(k) && !k.endsWith('_set') && !k.endsWith('_hint')) return false
    return typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string'
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

export function normalizeChannelSettings(raw: unknown): ChannelSettingsView {
  const root = asRec(raw)
  const s = 'settings' in root && typeof root.settings === 'object' && root.settings !== null ? asRec(root.settings) : root
  const q = asRec(s.quiet_hours)
  const ev = asRec(s.events)
  const ch = asRec(s.channels)
  const inApp = asRec(ch.in_app)
  const webPush = asRec(ch.web_push)
  const feishu = asRec(ch.feishu)
  const webhook = asRec(ch.webhook)

  const events = {} as ChannelEventToggles
  for (const key of CHANNEL_EVENT_CATEGORIES) {
    events[key] = ev[key] !== false
  }

  const feishuHint = sanitizeSecretHint(feishu.app_secret_hint)
  const webhookHint = sanitizeSecretHint(webhook.secret_hint)
  const appId = typeof feishu.app_id === 'string' ? feishu.app_id.trim() : ''
  const chatId = typeof feishu.default_chat_id === 'string' ? feishu.default_chat_id.trim() : ''
  const baseUrl = typeof feishu.base_url === 'string' && feishu.base_url.trim() ? feishu.base_url.trim() : DEFAULT_FEISHU_BASE_URL
  const webhookUrl = typeof webhook.url === 'string' ? webhook.url.trim() : ''
  const appSecretSet = feishu.app_secret_set === true
  const secretSet = webhook.secret_set === true

  return {
    schema: CHANNEL_SETTINGS_SCHEMA,
    quiet_hours: {
      enabled: q.enabled === true,
      start_hour: clampHour(q.start_hour, 22),
      end_hour: clampHour(q.end_hour, 7),
      timezone: typeof q.timezone === 'string' && q.timezone.trim() ? q.timezone.trim() : 'UTC',
      bypass_quiet_for_urgent: q.bypass_quiet_for_urgent !== false,
    },
    events,
    channels: {
      in_app: { enabled: inApp.enabled !== false },
      web_push: { enabled: webPush.enabled !== false },
      feishu: {
        enabled: feishu.enabled === true,
        app_id: appId,
        app_id_set: typeof feishu.app_id_set === 'boolean' ? feishu.app_id_set : Boolean(appId),
        app_secret_set: appSecretSet,
        ...(feishuHint ? { app_secret_hint: feishuHint } : {}),
        app_secret_source: parseSecretSource(feishu.app_secret_source),
        user_identity_set: feishu.user_identity_set === true,
        user_identity_source: parseSecretSource(feishu.user_identity_source),
        default_chat_id: chatId,
        base_url: baseUrl,
        ready: typeof feishu.ready === 'boolean' ? feishu.ready : Boolean(appId && appSecretSet && chatId),
      },
      webhook: {
        enabled: webhook.enabled === true,
        url: webhookUrl,
        url_set: typeof webhook.url_set === 'boolean' ? webhook.url_set : Boolean(webhookUrl),
        secret_set: secretSet,
        ...(webhookHint ? { secret_hint: webhookHint } : {}),
        ready: typeof webhook.ready === 'boolean' ? webhook.ready : Boolean(webhookUrl),
      },
    },
    revision: nonNegInt(s.revision, 0),
    updated_at: typeof s.updated_at === 'string' && s.updated_at ? s.updated_at : new Date(0).toISOString(),
  }
}

export function normalizeChannelStatusItem(raw: unknown): ChannelStatusItem | null {
  const item = asRec(raw)
  const channel = parseChannelKind(item.channel)
  if (!channel) return null
  const stats = asRec(item.stats_24h)
  const meta = scrubMeta(item.meta)
  return {
    channel,
    display_name: typeof item.display_name === 'string' && item.display_name ? item.display_name : channel,
    enabled: item.enabled === true,
    configured: item.configured === true,
    state: parseChannelStatusState(item.state),
    detail: typeof item.detail === 'string' ? item.detail : '',
    ...(typeof item.last_attempt_at === 'string' && item.last_attempt_at ? { last_attempt_at: item.last_attempt_at } : {}),
    ...(typeof item.last_delivered_at === 'string' && item.last_delivered_at ? { last_delivered_at: item.last_delivered_at } : {}),
    ...(typeof item.last_error_code === 'string' && item.last_error_code ? { last_error_code: item.last_error_code } : {}),
    stats_24h: {
      sent: nonNegInt(stats.sent),
      failed: nonNegInt(stats.failed),
      unknown: nonNegInt(stats.unknown),
      skipped: nonNegInt(stats.skipped),
    },
    ...(meta ? { meta } : {}),
  }
}

export function normalizeChannelDeliveryRecord(raw: unknown): ChannelDeliveryRecord | null {
  const d = asRec(raw)
  const deliveryId = typeof d.delivery_id === 'string' ? d.delivery_id.trim() : ''
  const channel = typeof d.channel === 'string' ? d.channel.trim() : ''
  if (!deliveryId || !channel) return null
  const status = parseChannelDeliveryStatus(d.status)
  const reconcile =
    typeof d.reconcile_required === 'boolean' ? d.reconcile_required : status === 'unknown' ? true : undefined
  return {
    delivery_id: deliveryId,
    owner_ref: typeof d.owner_ref === 'string' && d.owner_ref ? d.owner_ref : 'owner_redacted',
    channel,
    event_type: typeof d.event_type === 'string' ? d.event_type : 'unknown',
    ...(typeof d.dedupe_key === 'string' && d.dedupe_key ? { dedupe_key: d.dedupe_key } : {}),
    status,
    ...(typeof d.reason === 'string' && d.reason ? { reason: d.reason } : {}),
    ...(typeof d.receipt_ref === 'string' && d.receipt_ref ? { receipt_ref: d.receipt_ref } : {}),
    ...(reconcile !== undefined ? { reconcile_required: reconcile } : {}),
    ...(typeof d.detail === 'string' && d.detail ? { detail: d.detail } : {}),
    created_at: typeof d.created_at === 'string' && d.created_at ? d.created_at : new Date(0).toISOString(),
  }
}

export function normalizeBriefDeliveryList(raw: unknown): BriefDeliveryItem[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: BriefDeliveryItem[] = []
  for (const item of raw) {
    const r = asRec(item)
    const channel = typeof r.channel === 'string' ? r.channel.trim() : ''
    if (!channel) continue
    const status = parseChannelDeliveryStatus(r.status)
    out.push({
      channel,
      status,
      ...(typeof r.reason === 'string' && r.reason ? { reason: r.reason } : {}),
    })
  }
  return out
}

export function normalizeChannelsOverview(raw: unknown): ChannelsOverview {
  const obj = asRec(raw)
  const statuses = Array.isArray(obj.statuses)
    ? obj.statuses.map(normalizeChannelStatusItem).filter((x): x is ChannelStatusItem => Boolean(x))
    : []
  const recentDeliveries = Array.isArray(obj.recent_deliveries)
    ? obj.recent_deliveries.map(normalizeChannelDeliveryRecord).filter((x): x is ChannelDeliveryRecord => Boolean(x))
    : []
  return {
    schema: CHANNELS_OVERVIEW_SCHEMA,
    settings: normalizeChannelSettings(obj.settings),
    statuses,
    recent_deliveries: recentDeliveries,
  }
}

export function normalizeChannelTestResult(raw: unknown): ChannelTestResult {
  const obj = asRec(raw)
  const channel = parseChannelKind(obj.channel) ?? 'in_app'
  const status = parseChannelDeliveryStatus(obj.status)
  const delivery =
    normalizeChannelDeliveryRecord(obj.delivery) ??
    ({
      delivery_id: 'dlv_unrecognized',
      owner_ref: 'owner_redacted',
      channel,
      event_type: 'channel.test',
      status,
      ...(status === 'unknown' ? { reconcile_required: true } : {}),
      created_at: new Date(0).toISOString(),
    } satisfies ChannelDeliveryRecord)
  return {
    ok: obj.ok === true && status === 'sent',
    channel,
    status,
    detail: typeof obj.detail === 'string' ? obj.detail : '',
    delivery,
  }
}

export function normalizeFeishuOutboundResult(raw: unknown): FeishuOutboundResult {
  const obj = asRec(raw)
  const action: FeishuOutboundAction =
    typeof obj.action === 'string' && (FEISHU_OUTBOUND_ACTIONS as readonly string[]).includes(obj.action)
      ? (obj.action as FeishuOutboundAction)
      : 'sendMessage'
  const identity: FeishuIdentityKind = obj.identity === 'user_identity' ? 'user_identity' : 'bot_identity'

  if (obj.status === 'sent' && typeof obj.receipt_ref === 'string') {
    return {
      schema: FEISHU_OUTBOUND_SCHEMA,
      status: 'sent',
      action,
      identity,
      receipt_ref: obj.receipt_ref,
      receipt_digest: typeof obj.receipt_digest === 'string' ? obj.receipt_digest : '',
      replayed: obj.replayed === true,
    }
  }
  if (obj.status === 'dry_run') {
    const preview = asRec(obj.preview)
    const requiredIdentity: FeishuIdentityKind =
      obj.required_identity === 'user_identity' ? 'user_identity' : 'bot_identity'
    return {
      schema: FEISHU_OUTBOUND_SCHEMA,
      status: 'dry_run',
      action,
      identity,
      required_identity: requiredIdentity,
      preview: {
        summary_line: typeof preview.summary_line === 'string' ? preview.summary_line : '',
        steps: Array.isArray(preview.steps) ? preview.steps.filter((s): s is string => typeof s === 'string') : [],
      },
    }
  }
  if (obj.status === 'denied') {
    return {
      schema: FEISHU_OUTBOUND_SCHEMA,
      status: 'denied',
      action,
      identity,
      reason: typeof obj.reason === 'string' && obj.reason ? obj.reason : 'outbound_denied',
    }
  }
  return {
    schema: FEISHU_OUTBOUND_SCHEMA,
    status: 'unknown',
    action,
    identity,
    reconcile_required: true,
    reconcile_reason:
      typeof obj.reconcile_reason === 'string' && obj.reconcile_reason
        ? obj.reconcile_reason
        : 'unrecognized_outbound_status',
  }
}
