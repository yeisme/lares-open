import { type PushSubscriptionJson, type PushTestResult, PushApiError, type PushTransport } from '@pa/api-client/push-api'

/** 演示 / mock 模式：只在内存里记订阅，不碰网络 */
export class MockPushTransport implements PushTransport {
  readonly endpoints = new Set<string>()
  async getPublicKey() {
    return 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U'
  }
  async subscribe(sub: PushSubscriptionJson) {
    this.endpoints.add(sub.endpoint)
  }
  async unsubscribe(endpoint: string) {
    this.endpoints.delete(endpoint)
  }
  async sendTest(): Promise<PushTestResult> {
    if (this.endpoints.size === 0) throw new PushApiError(409, 'no_push_subscription', '还没有推送订阅。')
    return { sent: this.endpoints.size, removed: 0, failed: 0 }
  }
}
