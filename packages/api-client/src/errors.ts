import type { ApiErrorPayload } from '@pa/contracts'

export class TransportClientError extends Error {
  constructor(public readonly payload: ApiErrorPayload) {
    super(payload.message)
    this.name = 'TransportClientError'
  }

  get code() { return this.payload.code }
  get status() { return this.payload.status }
  get retryable() { return this.payload.retryable }
  get recovery() { return this.payload.recovery }
  get correlation_id() { return this.payload.correlation_id }
}
