import { getDevUserRef } from '@pa/api-client/dev-user'
import { type AuthDevice, type AuthSession, type PairingCode, type AuthTransport } from '@pa/api-client/auth-api'

/** 演示 / mock 模式：始终视为已登录，配对码与设备是本地假数据 */
export class MockAuthTransport implements AuthTransport {
  private devices: AuthDevice[] = [{ device_id: 'dev_this', name: '这台电脑', current: true, created_at: new Date().toISOString() }]
  async getSession(): Promise<AuthSession> {
    return { mode: 'dev_owner', authenticated: true, owner_ref: getDevUserRef(), device: this.devices[0], bootstrap_available: false }
  }
  bootstrap() {
    return this.getSession()
  }
  pair() {
    return this.getSession()
  }
  async createPairingCode(): Promise<PairingCode> {
    return { code: 'DEMO2345', expires_at: new Date(Date.now() + 5 * 60_000).toISOString() }
  }
  async listDevices() {
    return [...this.devices]
  }
  async revokeDevice(deviceId: string) {
    this.devices = this.devices.filter((d) => d.device_id !== deviceId || d.current)
  }
  async logout() {}
}
