import type {
  PairedCompanionItem,
  PairingTicketItem,
  RealtimeSessionTicket,
} from '@pa/contracts'
import type { ApiHttpClient } from '../http'
import { ResumableEventStream, type ResumableEventStreamOptions } from '../stream'

export interface PushSubscriptionPayload {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface PushTestPayload {
  sent: number
  removed: number
  failed: number
}

export interface ClaimPairingInput {
  pairing_code: string
  public_key: string
  label?: string
}

export interface MobileApi {
  createPairingTicket(input?: { locked?: boolean }, opts?: { idempotencyKey?: string | true }): Promise<PairingTicketItem>
  claimPairingTicket(ticketId: string, input: ClaimPairingInput, opts?: { idempotencyKey?: string | true }): Promise<PairedCompanionItem>
  listCompanions(): Promise<{ companions: PairedCompanionItem[] }>
  touchCompanion(companionId: string): Promise<PairedCompanionItem>
  revokeCompanion(companionId: string): Promise<{ companion_id?: string; revoked?: boolean }>
  getPushPublicKey(): Promise<{ public_key: string }>
  subscribePush(subscription: PushSubscriptionPayload): Promise<void>
  unsubscribePush(endpoint: string): Promise<void>
  testPush(): Promise<PushTestPayload>
  createRealtimeSession(input?: { provider_kind?: RealtimeSessionTicket['provider_kind'] }): Promise<RealtimeSessionTicket>
  interruptRealtimeSession(sessionId: string): Promise<RealtimeSessionTicket>
  openEventStream<T = unknown>(
    options?: Omit<ResumableEventStreamOptions<T>, 'url' | 'baseUrl'>,
  ): ResumableEventStream<T>
}

export function createMobileApi(http: ApiHttpClient): MobileApi {
  return {
    createPairingTicket: (input, opts) =>
      http.post<PairingTicketItem>('/v1/pairing/tickets', input ?? {}, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    claimPairingTicket: (ticketId, input, opts) =>
      http.post<PairedCompanionItem>(`/v1/pairing/tickets/${encodeURIComponent(ticketId)}/claim`, input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    listCompanions: () => http.get<{ companions: PairedCompanionItem[] }>('/v1/pairing/companions'),
    touchCompanion: (companionId) =>
      http.post<PairedCompanionItem>(`/v1/pairing/companions/${encodeURIComponent(companionId)}`, {}),
    revokeCompanion: (companionId) =>
      http.delete<{ companion_id?: string; revoked?: boolean }>(
        `/v1/pairing/companions/${encodeURIComponent(companionId)}`,
      ),
    getPushPublicKey: () => http.get<{ public_key: string }>('/v1/push/public-key'),
    subscribePush: (subscription) => http.post<void>('/v1/push/subscriptions', subscription),
    unsubscribePush: (endpoint) => http.delete<void>('/v1/push/subscriptions', { body: { endpoint } }),
    testPush: () => http.post<PushTestPayload>('/v1/push/test', {}),
    createRealtimeSession: (input) => http.post<RealtimeSessionTicket>('/v1/realtime/sessions', input ?? {}),
    interruptRealtimeSession: (sessionId) =>
      http.post<RealtimeSessionTicket>(`/v1/realtime/sessions/${encodeURIComponent(sessionId)}/interrupt`, {}),
    openEventStream: <T = unknown>(options?: Omit<ResumableEventStreamOptions<T>, 'url' | 'baseUrl'>) =>
      new ResumableEventStream<T>({
        url: '/v1/ui/events',
        baseUrl: http.baseUrl,
        credentials: http.getCredentials(),
        fetch: http.getFetch(),
        headers: () => ({ ...http.getDefaultHeaders(), ...http.getAuthHeaders() }),
        ...options,
      }),
  }
}
