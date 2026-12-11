import { defaultBaseUrl } from './orchestration-http'
import {
  normalizeBotContinuityDigest,
  normalizeBotMemoryGrant,
  normalizeBotSessionHandoff,
  type BotContinuityDigest,
  type BotHandoffMode,
  type BotMemoryGrant,
  type BotMemoryGrantScope,
  type BotSessionHandoff,
} from '@pa/contracts'
import { BotMemoryApiError } from './bot-memory-api'
import { getDevUserRef } from './dev-user'

/** Bot 跨 session 延续（后端 server/src/bots/continuity.ts）。旧控制面 404 → 调用方按「未开放」处理（isBotMemoryUnsupported） */
export interface CreateBotHandoffInput {
  mode: BotHandoffMode
  to: { kind: 'bot' | 'team'; ref: string }
  summary?: string
  fromMessageRef?: string
  idempotencyKey: string
}

export interface GrantBotMemoryInput {
  memoryRef: string
  toBotRef: string
  scope: BotMemoryGrantScope
  idempotencyKey?: string
}

export interface BotContinuityTransport {
  readonly mode: 'live' | 'mock'
  digest(botRef: string): Promise<BotContinuityDigest>
  handoff(botRef: string, input: CreateBotHandoffInput): Promise<BotSessionHandoff>
  decide(botRef: string, handoffRef: string, decision: 'accept' | 'decline'): Promise<BotSessionHandoff>
  grant(botRef: string, input: GrantBotMemoryInput): Promise<BotMemoryGrant>
  revoke(botRef: string, grantRef: string): Promise<BotMemoryGrant>
}

export class HttpBotContinuityTransport implements BotContinuityTransport {
  readonly mode = 'live' as const
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new BotMemoryApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => undefined)) as ({ error?: { code?: string; message?: string } } & Record<string, unknown>) | undefined
    if (!res.ok) throw new BotMemoryApiError(res.status, body?.error?.code ?? 'unknown', body?.error?.message ?? res.statusText)
    if (body === undefined) throw new BotMemoryApiError(501, 'not_json', '控制面没有返回数据。')
    return body as T
  }
  private bot = (ref: string) => `/v1/bots/${encodeURIComponent(ref)}`

  async digest(botRef: string) {
    const out = await this.call<unknown>(`${this.bot(botRef)}/continuity`)
    if ((out as { schema?: unknown }).schema !== 'assistant.bot_continuity.v1') throw new BotMemoryApiError(501, 'schema_mismatch', '延续数据格式不认识。')
    return normalizeBotContinuityDigest(out)
  }
  async handoff(botRef: string, input: CreateBotHandoffInput) {
    const out = await this.call<{ handoff?: unknown }>(`${this.bot(botRef)}/handoffs`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: { mode: input.mode, to: input.to, ...(input.summary ? { summary: input.summary } : {}), ...(input.fromMessageRef ? { from_message_ref: input.fromMessageRef } : {}) },
    })
    return normalizeBotSessionHandoff(out.handoff)
  }
  async decide(botRef: string, handoffRef: string, decision: 'accept' | 'decline') {
    const out = await this.call<{ handoff?: unknown }>(`${this.bot(botRef)}/handoffs/${encodeURIComponent(handoffRef)}/${decision}`, { method: 'POST', body: {} })
    return normalizeBotSessionHandoff(out.handoff)
  }
  async grant(botRef: string, input: GrantBotMemoryInput) {
    const out = await this.call<{ grant?: unknown }>(`${this.bot(botRef)}/memory-grants`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: { memory_ref: input.memoryRef, to_bot_ref: input.toBotRef, scope: input.scope },
    })
    return normalizeBotMemoryGrant(out.grant)
  }
  async revoke(botRef: string, grantRef: string) {
    const out = await this.call<{ grant?: unknown }>(`${this.bot(botRef)}/memory-grants/${encodeURIComponent(grantRef)}`, { method: 'DELETE' })
    return normalizeBotMemoryGrant(out.grant)
  }
}

export function createBotContinuityTransport(opts: { baseUrl?: string } = {}): BotContinuityTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpBotContinuityTransport(baseUrl)
}
