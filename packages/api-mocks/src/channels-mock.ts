import {
  CHANNEL_EVENT_CATEGORIES,
  CHANNEL_KINDS,
  CHANNEL_SETTINGS_SCHEMA,
  CHANNELS_OVERVIEW_SCHEMA,
  FEISHU_OUTBOUND_SCHEMA,
  sanitizeSecretHint,
  type ChannelDeliveryRecord,
  type ChannelDeliveryStatus,
  type ChannelEventCategory,
  type ChannelEventToggles,
  type ChannelKind,
  type ChannelQuietHours,
  type ChannelSettingsView,
  type ChannelsOverview,
  type ChannelStatusItem,
  type ChannelStatusState,
  type ChannelTestResult,
  type FeishuOutboundRequest,
  type FeishuOutboundResult,
} from '@pa/contracts'
import { type ChannelSettingsPatch, ChannelsApiError, type ChannelsTransport } from '@pa/api-client/channels-api'

export interface MockChannelsInit {
  killSwitchBlocked?: boolean
  pushSubscriptionCount?: number
  deliveries?: ChannelDeliveryRecord[]
  statusOverrides?: Partial<Record<ChannelKind, Partial<ChannelStatusItem>>>
  feishuSecret?: string
  feishuUserToken?: string
  webhookSecret?: string
}

const DEFAULT_FEISHU_BASE_URL = 'https://open.feishu.cn'

function defaultEvents(): ChannelEventToggles {
  const out = {} as ChannelEventToggles
  for (const k of CHANNEL_EVENT_CATEGORIES) out[k] = true
  return out
}

function assertHttpUrl(raw: string, field: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw new ChannelsApiError(400, 'invalid_argument', `${field} must be a valid URL.`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ChannelsApiError(400, 'invalid_argument', `${field} must use http(s).`)
  }
  return parsed.toString()
}

/** 演示 / 单测使用的内存通道传输：完整还原版本前置校验（400/428/409）、密钥不回显与投递回执状态枚举。 */
export class MockChannelsTransport implements ChannelsTransport {
  private killSwitchBlocked: boolean
  private pushSubCount: number
  private feishuAppSecret?: string
  private feishuUserToken?: string
  private webhookSecret?: string
  private statusOverrides: Partial<Record<ChannelKind, Partial<ChannelStatusItem>>>
  private deliveries: ChannelDeliveryRecord[]
  private feishuReceipts = new Map<string, FeishuOutboundResult>()
  private seq = 1
  private state: {
    quiet_hours: ChannelQuietHours
    events: ChannelEventToggles
    in_app_enabled: boolean
    web_push_enabled: boolean
    feishu_enabled: boolean
    feishu_app_id: string
    feishu_chat_id: string
    feishu_base_url: string
    webhook_enabled: boolean
    webhook_url: string
    revision: number
    updated_at: string
  }

  constructor(init: MockChannelsInit = {}) {
    this.killSwitchBlocked = Boolean(init.killSwitchBlocked)
    this.pushSubCount = init.pushSubscriptionCount ?? 1
    this.feishuAppSecret = init.feishuSecret
    this.feishuUserToken = init.feishuUserToken
    this.webhookSecret = init.webhookSecret
    this.statusOverrides = { ...init.statusOverrides }
    this.deliveries = init.deliveries
      ? init.deliveries.map((d) => ({ ...d }))
      : [
          {
            delivery_id: 'dlv_mock_seed_1',
            owner_ref: 'usr_mock',
            channel: 'in_app',
            event_type: 'steward.brief_delivered',
            status: 'sent',
            detail: '应用内晨报已写入收件箱',
            created_at: '2026-11-14T00:30:00Z',
          },
          {
            delivery_id: 'dlv_mock_seed_2',
            owner_ref: 'usr_mock',
            channel: 'web_push',
            event_type: 'steward.brief_delivered',
            status: 'sent',
            detail: 'sent=1,removed=0,failed=0',
            created_at: '2026-11-14T00:30:02Z',
          },
        ]
    this.state = {
      quiet_hours: {
        enabled: false,
        start_hour: 22,
        end_hour: 7,
        timezone: 'Asia/Shanghai',
        bypass_quiet_for_urgent: true,
      },
      events: defaultEvents(),
      in_app_enabled: true,
      web_push_enabled: true,
      feishu_enabled: false,
      feishu_app_id: '',
      feishu_chat_id: '',
      feishu_base_url: DEFAULT_FEISHU_BASE_URL,
      webhook_enabled: false,
      webhook_url: '',
      revision: 0,
      updated_at: '2026-11-14T00:00:00Z',
    }
  }

  setKillSwitchBlocked(blocked: boolean): void {
    this.killSwitchBlocked = blocked
  }

  setPushSubscriptionCount(count: number): void {
    this.pushSubCount = Math.max(0, Math.trunc(count))
  }

  setStatusOverride(channel: ChannelKind, override?: Partial<ChannelStatusItem>): void {
    if (!override) delete this.statusOverrides[channel]
    else this.statusOverrides[channel] = override
  }

  appendMockDelivery(record: Omit<ChannelDeliveryRecord, 'delivery_id' | 'owner_ref' | 'created_at'> & { delivery_id?: string; created_at?: string }): ChannelDeliveryRecord {
    const full: ChannelDeliveryRecord = {
      delivery_id: record.delivery_id ?? `dlv_mock_${this.seq++}`,
      owner_ref: 'usr_mock',
      created_at: record.created_at ?? new Date().toISOString(),
      ...record,
      ...(record.status === 'unknown' && record.reconcile_required === undefined ? { reconcile_required: true } : {}),
    }
    this.deliveries.push(full)
    return { ...full }
  }

  private buildSettingsView(): ChannelSettingsView {
    const feishuHint = sanitizeSecretHint(this.feishuAppSecret)
    const webhookHint = sanitizeSecretHint(this.webhookSecret)
    const feishuReady = Boolean(this.state.feishu_app_id && this.feishuAppSecret && this.state.feishu_chat_id)
    return {
      schema: CHANNEL_SETTINGS_SCHEMA,
      quiet_hours: { ...this.state.quiet_hours },
      events: { ...this.state.events },
      channels: {
        in_app: { enabled: this.state.in_app_enabled },
        web_push: { enabled: this.state.web_push_enabled },
        feishu: {
          enabled: this.state.feishu_enabled,
          app_id: this.state.feishu_app_id,
          app_id_set: Boolean(this.state.feishu_app_id),
          app_secret_set: Boolean(this.feishuAppSecret),
          ...(feishuHint ? { app_secret_hint: feishuHint } : {}),
          app_secret_source: this.feishuAppSecret ? 'settings' : 'none',
          user_identity_set: Boolean(this.feishuUserToken),
          user_identity_source: this.feishuUserToken ? 'settings' : 'none',
          default_chat_id: this.state.feishu_chat_id,
          base_url: this.state.feishu_base_url,
          ready: feishuReady,
        },
        webhook: {
          enabled: this.state.webhook_enabled,
          url: this.state.webhook_url,
          url_set: Boolean(this.state.webhook_url),
          secret_set: Boolean(this.webhookSecret),
          ...(webhookHint ? { secret_hint: webhookHint } : {}),
          ready: Boolean(this.state.webhook_url),
        },
      },
      revision: this.state.revision,
      updated_at: this.state.updated_at,
    }
  }

  private buildStatuses(view: ChannelSettingsView): ChannelStatusItem[] {
    const compute = (
      channel: ChannelKind,
      displayName: string,
      enabled: boolean,
      configured: boolean,
      readyDetail: string,
      setupDetail: string,
      meta?: Record<string, unknown>,
    ): ChannelStatusItem => {
      const items = this.deliveries.filter((d) => d.channel === channel)
      const last = items[items.length - 1]
      const lastOk = [...items].reverse().find((d) => d.status === 'sent')
      const lastErr = [...items].reverse().find((d) => d.status === 'failed' || d.status === 'unknown' || d.status === 'denied')
      let state: ChannelStatusState
      let detail = readyDetail
      if (this.killSwitchBlocked) {
        state = 'blocked'
        detail = '通知熔断开关已开启'
      } else if (!enabled) {
        state = 'disabled'
        detail = '通道已关闭'
      } else if (!configured) {
        state = 'needs_setup'
        detail = setupDetail
      } else if (last?.status === 'unknown') {
        state = 'degraded'
        detail = `最近一次投递结果未知（${lastErr?.reason ?? 'reconcile_required'}）`
      } else if (last?.status === 'failed' || last?.status === 'denied') {
        state = 'error'
        detail = `最近一次投递失败（${lastErr?.reason ?? 'delivery_failed'}）`
      } else {
        state = 'ready'
      }

      const base: ChannelStatusItem = {
        channel,
        display_name: displayName,
        enabled,
        configured,
        state,
        detail,
        ...(last?.created_at ? { last_attempt_at: last.created_at } : {}),
        ...(lastOk?.created_at ? { last_delivered_at: lastOk.created_at } : {}),
        ...(lastErr?.reason ? { last_error_code: lastErr.reason } : {}),
        stats_24h: {
          sent: items.filter((d) => d.status === 'sent').length,
          failed: items.filter((d) => d.status === 'failed' || d.status === 'denied').length,
          unknown: items.filter((d) => d.status === 'unknown').length,
          skipped: items.filter((d) => d.status === 'skipped' || d.status === 'suppressed').length,
        },
        ...(meta ? { meta } : {}),
      }
      const over = this.statusOverrides[channel]
      return over ? { ...base, ...over } : base
    }

    return [
      compute('in_app', '应用内通知', view.channels.in_app.enabled, true, '应用内通知与收件箱实时可用', ''),
      compute(
        'web_push',
        '浏览器 Web Push',
        view.channels.web_push.enabled,
        this.pushSubCount > 0,
        `已绑定 ${this.pushSubCount} 台设备订阅`,
        '尚未在当前账号绑定浏览器推送订阅',
        { subscription_count: this.pushSubCount },
      ),
      compute(
        'feishu',
        '飞书机器人出站',
        view.channels.feishu.enabled,
        view.channels.feishu.ready,
        '飞书凭证与目标会话已就绪',
        '需配置 App ID、App Secret 与目标 Chat ID',
        {
          app_id_set: view.channels.feishu.app_id_set,
          app_secret_set: view.channels.feishu.app_secret_set,
          chat_id_set: Boolean(view.channels.feishu.default_chat_id),
          user_identity_set: view.channels.feishu.user_identity_set,
        },
      ),
      compute(
        'webhook',
        '签名 Webhook',
        view.channels.webhook.enabled,
        view.channels.webhook.ready,
        'Webhook 回调地址已就绪',
        '需配置 Webhook 目标 URL',
        {
          url_set: view.channels.webhook.url_set,
          secret_set: view.channels.webhook.secret_set,
        },
      ),
    ]
  }

  async overview(limit = 30): Promise<ChannelsOverview> {
    const settings = this.buildSettingsView()
    return {
      schema: CHANNELS_OVERVIEW_SCHEMA,
      settings,
      statuses: this.buildStatuses(settings),
      recent_deliveries: this.deliveries
        .slice(-Math.max(1, limit))
        .reverse()
        .map((d) => ({ ...d })),
    }
  }

  async getSettings(): Promise<ChannelSettingsView> {
    return this.buildSettingsView()
  }

  async updateSettings(patch: ChannelSettingsPatch, expectedRevision?: number): Promise<ChannelsOverview> {
    if (expectedRevision === undefined) {
      throw new ChannelsApiError(428, 'precondition_required', 'Updating channel settings requires expected_revision or If-Match.')
    }
    if (!Number.isInteger(expectedRevision)) {
      throw new ChannelsApiError(400, 'invalid_argument', 'expected_revision / If-Match must be an integer revision.')
    }
    if (expectedRevision !== this.state.revision) {
      throw new ChannelsApiError(409, 'revision_conflict', 'Channel settings changed elsewhere; reload and retry.', true, 'reload')
    }

    const next = structuredClone(this.state)
    let nextFeishuSecret = this.feishuAppSecret
    let nextFeishuUserToken = this.feishuUserToken
    let nextWebhookSecret = this.webhookSecret

    if (patch.quiet_hours) {
      const q = patch.quiet_hours
      if (q.enabled !== undefined) next.quiet_hours.enabled = Boolean(q.enabled)
      if (q.start_hour !== undefined) {
        if (!Number.isInteger(q.start_hour) || q.start_hour < 0 || q.start_hour > 23) {
          throw new ChannelsApiError(400, 'invalid_argument', 'quiet_hours.start_hour must be 0..23.')
        }
        next.quiet_hours.start_hour = q.start_hour
      }
      if (q.end_hour !== undefined) {
        if (!Number.isInteger(q.end_hour) || q.end_hour < 0 || q.end_hour > 23) {
          throw new ChannelsApiError(400, 'invalid_argument', 'quiet_hours.end_hour must be 0..23.')
        }
        next.quiet_hours.end_hour = q.end_hour
      }
      if (q.timezone !== undefined) {
        const tz = q.timezone.trim()
        try {
          new Intl.DateTimeFormat('en-US', { timeZone: tz })
        } catch {
          throw new ChannelsApiError(400, 'invalid_argument', 'Unknown timezone.')
        }
        next.quiet_hours.timezone = tz
      }
      if (q.bypass_quiet_for_urgent !== undefined) {
        next.quiet_hours.bypass_quiet_for_urgent = Boolean(q.bypass_quiet_for_urgent)
      }
    }

    if (patch.events) {
      for (const [k, v] of Object.entries(patch.events)) {
        if (!(CHANNEL_EVENT_CATEGORIES as readonly string[]).includes(k)) {
          throw new ChannelsApiError(400, 'invalid_argument', `Unknown channel event category: ${k}.`)
        }
        next.events[k as ChannelEventCategory] = Boolean(v)
      }
    }

    if (patch.channels) {
      const ch = patch.channels
      if (ch.in_app?.enabled !== undefined) next.in_app_enabled = Boolean(ch.in_app.enabled)
      if (ch.web_push?.enabled !== undefined) next.web_push_enabled = Boolean(ch.web_push.enabled)
      if (ch.feishu) {
        const fs = ch.feishu
        if (fs.enabled !== undefined) next.feishu_enabled = Boolean(fs.enabled)
        if (fs.app_id !== undefined) next.feishu_app_id = fs.app_id.trim()
        if (fs.default_chat_id !== undefined) next.feishu_chat_id = fs.default_chat_id.trim()
        if (fs.base_url !== undefined) {
          const b = fs.base_url.trim()
          next.feishu_base_url = b ? assertHttpUrl(b, 'channels.feishu.base_url').replace(/\/+$/, '') : DEFAULT_FEISHU_BASE_URL
        }
        if ('app_secret' in fs) {
          if (fs.app_secret === null || fs.app_secret === '') nextFeishuSecret = undefined
          else if (typeof fs.app_secret === 'string') nextFeishuSecret = fs.app_secret.trim()
        }
        if ('user_access_token' in fs) {
          if (fs.user_access_token === null || fs.user_access_token === '') nextFeishuUserToken = undefined
          else if (typeof fs.user_access_token === 'string') nextFeishuUserToken = fs.user_access_token.trim()
        }
      }
      if (ch.webhook) {
        const wh = ch.webhook
        if (wh.enabled !== undefined) next.webhook_enabled = Boolean(wh.enabled)
        if (wh.url !== undefined) {
          const u = wh.url.trim()
          next.webhook_url = u ? assertHttpUrl(u, 'channels.webhook.url') : ''
        }
        if ('secret' in wh) {
          if (wh.secret === null || wh.secret === '') nextWebhookSecret = undefined
          else if (typeof wh.secret === 'string') nextWebhookSecret = wh.secret.trim()
        }
      }
    }

    if (next.feishu_enabled && (!next.feishu_app_id || !nextFeishuSecret || !next.feishu_chat_id)) {
      throw new ChannelsApiError(
        400,
        'channel_not_configured',
        'Enabling Feishu channel requires app_id, app_secret and default_chat_id.',
      )
    }
    if (next.webhook_enabled && !next.webhook_url) {
      throw new ChannelsApiError(400, 'channel_not_configured', 'Enabling webhook channel requires a webhook URL.')
    }

    next.revision = this.state.revision + 1
    next.updated_at = new Date().toISOString()
    this.state = next
    this.feishuAppSecret = nextFeishuSecret
    this.feishuUserToken = nextFeishuUserToken
    this.webhookSecret = nextWebhookSecret
    return this.overview()
  }

  async listDeliveries(limit = 50): Promise<ChannelDeliveryRecord[]> {
    return this.deliveries
      .slice(-Math.max(1, limit))
      .reverse()
      .map((d) => ({ ...d }))
  }

  async testChannel(
    channel: ChannelKind,
    input: { chat_id?: string; text?: string; idempotency_key?: string } = {},
  ): Promise<ChannelTestResult> {
    if (!(CHANNEL_KINDS as readonly string[]).includes(channel)) {
      throw new ChannelsApiError(400, 'invalid_argument', `Unknown channel: ${channel}.`)
    }
    if (this.killSwitchBlocked) {
      throw new ChannelsApiError(503, 'notification_disabled', 'Notification kill-switch is active.')
    }
    if (channel === 'web_push' && this.pushSubCount === 0) {
      throw new ChannelsApiError(409, 'no_push_subscription', 'No push subscription is registered.', false, 'subscribe_first')
    }
    if (channel === 'feishu') {
      const chatId = input.chat_id?.trim() || this.state.feishu_chat_id
      if (!this.state.feishu_app_id || !this.feishuAppSecret) {
        throw new ChannelsApiError(503, 'writer_unavailable', 'Feishu app_id and app_secret are not configured.', false, 'configure_credentials')
      }
      if (!chatId) {
        throw new ChannelsApiError(400, 'invalid_argument', 'Feishu test delivery requires default_chat_id or chat_id.')
      }
    }
    if (channel === 'webhook' && !this.state.webhook_url) {
      throw new ChannelsApiError(409, 'channel_not_configured', 'Webhook URL is not configured.', false, 'configure_channel')
    }
    const status: ChannelDeliveryStatus = 'sent'
    const delivery = this.appendMockDelivery({
      channel,
      event_type: 'channel.test',
      status,
      detail: `${channel} 测试通知已发出`,
    })
    return {
      ok: true,
      channel,
      status,
      detail: `${channel} 测试通知已发送。`,
      delivery,
    }
  }

  async sendFeishuOutbound(request: FeishuOutboundRequest): Promise<FeishuOutboundResult> {
    if (!request.idempotency_key) {
      throw new ChannelsApiError(400, 'idempotency_key_required', 'Feishu outbound actions require an Idempotency-Key.')
    }
    const identity = request.identity ?? 'bot_identity'
    if (request.dry_run) {
      return {
        schema: FEISHU_OUTBOUND_SCHEMA,
        status: 'dry_run',
        action: request.action,
        identity,
        required_identity: request.action === 'sendMessage' ? 'bot_identity' : 'user_identity',
        preview: {
          summary_line: `预览飞书出站动作：${request.action}`,
          steps: ['核对身份授权', '发送出站请求并记录回执'],
        },
      }
    }
    const prior = this.feishuReceipts.get(request.idempotency_key)
    if (prior && prior.status === 'sent') {
      return { ...prior, replayed: true }
    }
    if (!this.state.feishu_app_id || !this.feishuAppSecret) {
      return {
        schema: FEISHU_OUTBOUND_SCHEMA,
        status: 'denied',
        action: request.action,
        identity,
        reason: 'bot_credentials_missing',
      }
    }
    const sent: FeishuOutboundResult = {
      schema: FEISHU_OUTBOUND_SCHEMA,
      status: 'sent',
      action: request.action,
      identity,
      receipt_ref: `rcpt_fs_${this.seq++}`,
      receipt_digest: `sha256:mock_${request.idempotency_key}`,
      replayed: false,
    }
    this.feishuReceipts.set(request.idempotency_key, sent)
    return sent
  }
}
