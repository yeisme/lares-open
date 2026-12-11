import { defaultBaseUrl } from './orchestration-http'
import type { LaresMemoryTombstoneView, SystemMetricsSnapshot } from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/** Bot 记忆透镜 / 档案补丁 / 系统指标（后端 server/src/lares/routes.ts）。旧控制面 404，调用方按 unavailable 处理 */
export interface BotMemoryEntryView {
  memory_ref: string
  bot_ref?: string
  topic: string
  text: string
  importance?: number
  hits?: number
  created_at?: string
  last_used_at?: string
}

export interface BotMemoryLens {
  memories: BotMemoryEntryView[]
  tombstones: LaresMemoryTombstoneView[]
  locked: boolean
}

export interface ForgetMemoryResult extends BotMemoryLens {
  replayed: boolean
  tombstone: LaresMemoryTombstoneView
}

export class BotMemoryApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
/** 旧控制面没有这些路由（404/405/501）或连不上：界面显示「未开放」 */
export const isBotMemoryUnsupported = (e: unknown): boolean => e instanceof BotMemoryApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

export interface BotMemoryTransport {
  readonly mode: 'live' | 'mock'
  lens(botRef: string): Promise<BotMemoryLens>
  forget(botRef: string, input: { memoryRef?: string; phrase?: string; idempotencyKey: string }): Promise<ForgetMemoryResult>
  patchDossier(botRef: string, patch: Record<string, unknown>): Promise<void>
  systemMetrics(): Promise<SystemMetricsSnapshot>
}

export class HttpBotMemoryTransport implements BotMemoryTransport {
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
    // 静态托管（没接控制面）会回 HTML：按不支持处理，别当成空数据
    if (body === undefined) throw new BotMemoryApiError(501, 'not_json', '控制面没有返回数据。')
    return body as T
  }
  private bot = (ref: string) => `/v1/bots/${encodeURIComponent(ref)}`

  async lens(botRef: string) {
    const [m, t] = await Promise.all([
      this.call<{ memories?: BotMemoryEntryView[]; locked?: boolean }>(`${this.bot(botRef)}/memories`),
      this.call<{ tombstones?: LaresMemoryTombstoneView[]; locked?: boolean }>(`${this.bot(botRef)}/memory-tombstones`),
    ])
    return { memories: m.memories ?? [], tombstones: t.tombstones ?? [], locked: Boolean(m.locked || t.locked) }
  }
  async forget(botRef: string, input: { memoryRef?: string; phrase?: string; idempotencyKey: string }) {
    const out = await this.call<Omit<ForgetMemoryResult, 'locked'>>(`${this.bot(botRef)}/memory-tombstones`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: input.memoryRef ? { memory_ref: input.memoryRef } : { phrase: input.phrase },
    })
    return { ...out, memories: out.memories ?? [], tombstones: out.tombstones ?? [], locked: false }
  }
  async patchDossier(botRef: string, patch: Record<string, unknown>) {
    await this.call(`${this.bot(botRef)}/dossier`, { method: 'PATCH', body: patch })
  }
  async systemMetrics() {
    const out = await this.call<SystemMetricsSnapshot>('/v1/system/metrics')
    if (out.schema !== 'lares.system_metrics.v1') throw new BotMemoryApiError(501, 'schema_mismatch', '指标格式不认识。')
    return out
  }
}

export function createBotMemoryTransport(opts: { baseUrl?: string } = {}): BotMemoryTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpBotMemoryTransport(baseUrl)
}
