import { defaultBaseUrl } from './orchestration-http'
import {
  normalizeChannelDeliveryRecord,
  normalizeChannelSettings,
  normalizeChannelsOverview,
  normalizeChannelTestResult,
  normalizeFeishuOutboundResult,
  type ChannelDeliveryRecord,
  type ChannelEventToggles,
  type ChannelKind,
  type ChannelQuietHours,
  type ChannelSettingsView,
  type ChannelsOverview,
  type ChannelTestResult,
  type FeishuOutboundRequest,
  type FeishuOutboundResult,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

export interface ChannelSettingsPatch {
  quiet_hours?: Partial<ChannelQuietHours>
  events?: Partial<ChannelEventToggles>
  channels?: {
    in_app?: { enabled?: boolean }
    web_push?: { enabled?: boolean }
    feishu?: {
      enabled?: boolean
      app_id?: string
      default_chat_id?: string
      base_url?: string
      /** 省略该键表示保留原密钥；传空串或 null 表示显式清除 */
      app_secret?: string | null
      /** 省略该键表示保留原令牌；传空串或 null 表示显式清除 */
      user_access_token?: string | null
    }
    webhook?: {
      enabled?: boolean
      url?: string
      /** 省略该键表示保留原密钥；传空串或 null 表示显式清除 */
      secret?: string | null
    }
  }
}

export class ChannelsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly recovery?: string,
  ) {
    super(message)
    this.name = 'ChannelsApiError'
  }
}

export interface ChannelsTransport {
  overview(limit?: number): Promise<ChannelsOverview>
  getSettings(): Promise<ChannelSettingsView>
  updateSettings(patch: ChannelSettingsPatch, expectedRevision?: number): Promise<ChannelsOverview>
  listDeliveries(limit?: number): Promise<ChannelDeliveryRecord[]>
  testChannel(
    channel: ChannelKind,
    input?: { chat_id?: string; text?: string; idempotency_key?: string },
  ): Promise<ChannelTestResult>
  sendFeishuOutbound(request: FeishuOutboundRequest): Promise<FeishuOutboundResult>
}

export class HttpChannelsTransport implements ChannelsTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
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
      throw new ChannelsApiError(0, 'network_unavailable', '连不上服务器。', true, 'verify_control_plane')
    }
    const body = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; retryable?: boolean; recovery?: string }
      code?: string
      message?: string
      retryable?: boolean
      recovery?: string
    }
    if (!res.ok) {
      const errObj = body.error ?? body
      throw new ChannelsApiError(
        res.status,
        errObj.code ?? 'unknown',
        errObj.message ?? res.statusText,
        errObj.retryable === true,
        errObj.recovery,
      )
    }
    return body as T
  }

  async overview(limit = 30): Promise<ChannelsOverview> {
    const raw = await this.call<unknown>(`/v1/channels?limit=${limit}`)
    return normalizeChannelsOverview(raw)
  }

  async getSettings(): Promise<ChannelSettingsView> {
    const raw = await this.call<unknown>('/v1/channels/settings')
    return normalizeChannelSettings(raw)
  }

  async updateSettings(patch: ChannelSettingsPatch, expectedRevision?: number): Promise<ChannelsOverview> {
    const raw = await this.call<unknown>('/v1/channels/settings', {
      method: 'PUT',
      body: {
        ...patch,
        ...(expectedRevision !== undefined ? { expected_revision: expectedRevision } : {}),
      },
      headers: expectedRevision !== undefined ? { 'If-Match': String(expectedRevision) } : undefined,
    })
    return normalizeChannelsOverview(raw)
  }

  async listDeliveries(limit = 50): Promise<ChannelDeliveryRecord[]> {
    const raw = await this.call<{ deliveries?: unknown[] }>(`/v1/channels/deliveries?limit=${limit}`)
    return (Array.isArray(raw.deliveries) ? raw.deliveries : [])
      .map(normalizeChannelDeliveryRecord)
      .filter((x): x is ChannelDeliveryRecord => Boolean(x))
  }

  async testChannel(
    channel: ChannelKind,
    input: { chat_id?: string; text?: string; idempotency_key?: string } = {},
  ): Promise<ChannelTestResult> {
    const idem = input.idempotency_key || `test:${channel}:${Date.now()}`
    const raw = await this.call<unknown>(`/v1/channels/${encodeURIComponent(channel)}/test`, {
      method: 'POST',
      body: {
        ...(input.chat_id ? { chat_id: input.chat_id } : {}),
        ...(input.text ? { text: input.text } : {}),
      },
      headers: { 'Idempotency-Key': idem },
    })
    return normalizeChannelTestResult(raw)
  }

  async sendFeishuOutbound(request: FeishuOutboundRequest): Promise<FeishuOutboundResult> {
    if (!request.idempotency_key) {
      throw new ChannelsApiError(400, 'idempotency_key_required', 'Feishu outbound actions require an Idempotency-Key.')
    }
    const raw = await this.call<unknown>('/v1/connectors/feishu/outbound', {
      method: 'POST',
      body: request,
      headers: { 'Idempotency-Key': request.idempotency_key },
    })
    return normalizeFeishuOutboundResult(raw)
  }
}
export type { ChannelDeliveryRecord } from '@pa/contracts'

export type { ChannelDeliveryStatus } from '@pa/contracts'

export type { ChannelEventCategory } from '@pa/contracts'

export type { ChannelEventToggles } from '@pa/contracts'

export type { ChannelKind } from '@pa/contracts'

export type { ChannelQuietHours } from '@pa/contracts'

export type { ChannelSettingsView } from '@pa/contracts'

export type { ChannelsOverview } from '@pa/contracts'

export type { ChannelStatusItem } from '@pa/contracts'

export type { ChannelStatusState } from '@pa/contracts'

export type { ChannelTestResult } from '@pa/contracts'

export type { FeishuOutboundRequest } from '@pa/contracts'

export type { FeishuOutboundResult } from '@pa/contracts'

export function createChannelsTransport(opts: { baseUrl?: string } = {}): ChannelsTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpChannelsTransport(baseUrl)
}
