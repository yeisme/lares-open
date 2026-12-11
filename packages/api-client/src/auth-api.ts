import { getDevUserRef } from './dev-user'

/** 后端 /v1/auth/*：首台设备开通、配对码、设备列表、退出。浏览器一律走 cookie，不把令牌交给页面 */
export type AuthMode = 'session' | 'dev_owner' | 'proxy' | string

export interface AuthDevice {
  device_id: string
  name: string
  created_at?: string
  last_seen_at?: string
  current?: boolean
}

export interface AuthSession {
  mode: AuthMode
  authenticated: boolean
  owner_ref?: string
  device?: AuthDevice
  bootstrap_available: boolean
}

export interface PairingCode {
  code: string
  expires_at: string
}

export class AuthApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}

export interface AuthTransport {
  getSession(): Promise<AuthSession>
  bootstrap(input: { device_name: string; setup_code?: string }): Promise<AuthSession>
  pair(input: { code: string; device_name: string }): Promise<AuthSession>
  createPairingCode(): Promise<PairingCode>
  listDevices(): Promise<AuthDevice[]>
  revokeDevice(deviceId: string): Promise<void>
  logout(): Promise<void>
}

export class HttpAuthTransport {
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
      throw new AuthApiError(0, 'network_unavailable', '连不上服务器。')
    }
    if (res.status === 204) return undefined as T
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new AuthApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }

  getSession() {
    return this.call<AuthSession>('/v1/auth/session')
  }
  registerDevice(input: { device_name: string; setup_code?: string }) {
    return this.call<void>('/v1/auth/bootstrap', { method: 'POST', body: { ...input, transport: 'cookie' } })
  }
  pairDevice(input: { code: string; device_name: string }) {
    return this.call<void>('/v1/auth/pair', { method: 'POST', body: { code: input.code.replace(/[\s-]/g, '').toUpperCase(), device_name: input.device_name, transport: 'cookie' } })
  }
  createPairingCode() {
    return this.call<PairingCode>('/v1/auth/pairing-codes', { method: 'POST', body: {} })
  }
  async listDevices() {
    return (await this.call<{ devices: AuthDevice[] }>('/v1/auth/devices')).devices
  }
  revokeDevice(deviceId: string) {
    return this.call<void>(`/v1/auth/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' })
  }
  logout() {
    return this.call<void>('/v1/auth/logout', { method: 'POST', body: {} })
  }
}
