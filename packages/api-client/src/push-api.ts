import { getDevUserRef } from './dev-user'

/** 后端 /v1/push/*：自托管 Web Push（VAPID）。订阅本身不是秘密，但页面不落 Web Storage，由浏览器自己保管 */
export interface PushSubscriptionJson {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface PushTestResult {
  sent: number
  removed: number
  failed: number
}

export class PushApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface PushTransport {
  getPublicKey(): Promise<string>
  subscribe(sub: PushSubscriptionJson): Promise<void>
  unsubscribe(endpoint: string): Promise<void>
  sendTest(): Promise<PushTestResult>
}

export class HttpPushTransport implements PushTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new PushApiError(0, 'network_unavailable', '连不上服务器。')
    }
    if (res.status === 204) return undefined as T
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new PushApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }

  async getPublicKey() {
    return (await this.call<{ public_key: string }>('/v1/push/public-key')).public_key
  }
  async subscribe(sub: PushSubscriptionJson) {
    await this.call('/v1/push/subscriptions', { method: 'POST', body: sub })
  }
  async unsubscribe(endpoint: string) {
    await this.call('/v1/push/subscriptions', { method: 'DELETE', body: { endpoint } })
  }
  sendTest() {
    return this.call<PushTestResult>('/v1/push/test', { method: 'POST', body: {} })
  }
}
