import { defaultBaseUrl } from './orchestration-http'
import type {
  Routine,
  RoutineFireResponse,
  RoutineFiringList,
  RoutineInput,
  RoutineList,
  RoutinePatch,
  RoutinePreview,
  RoutineRotateTokenResponse,
  RoutineTrigger,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/**
 * lares.routine.v1 传输层（`/v1/routines*`）。旧控制面 404/405/501：调用方按 unsupported 处理并收起入口；
 * 没有 `?mode=mock` 时绝不回退假数据。
 */

/** 新建时可附带：同一次调用里关掉该 Bot 旧的常驻间隔。字段名只在这里出现，服务端改名时只改这一处。 */
export const REPLACE_RESIDENT_FIELD = 'replace_resident' as const
export type RoutineCreateInput = RoutineInput & { [REPLACE_RESIDENT_FIELD]?: boolean }

export class RoutinesApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
/** 控制面没有例行路由（404/405/501）或连不上 */
export const isRoutinesUnsupported = (e: unknown): boolean => e instanceof RoutinesApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

/** 乐观并发冲突：别处已经改过（409 / 412） */
export const isRoutineConflict = (e: unknown): boolean => e instanceof RoutinesApiError && (e.status === 409 || e.status === 412)

export interface RoutinesTransport {
  list(): Promise<RoutineList>
  get(ref: string): Promise<Routine>
  /** Pass the same `idempotencyKey` when retrying the same create; the server then returns the original routine. */
  create(input: RoutineCreateInput, opts?: { idempotencyKey?: string }): Promise<Routine>
  patch(ref: string, patch: RoutinePatch, revision: number): Promise<Routine>
  remove(ref: string): Promise<void>
  runNow(ref: string): Promise<RoutineFireResponse>
  pause(ref: string): Promise<Routine>
  resume(ref: string): Promise<Routine>
  firings(ref: string, q?: { limit?: number }): Promise<RoutineFiringList>
  preview(trigger: RoutineTrigger): Promise<RoutinePreview>
  /** 生成 / 轮换 webhook 令牌；明文只在这次响应里出现一次，revision 会 +1 */
  rotateToken(ref: string): Promise<RoutineRotateTokenResponse>
}

const newIdempotencyKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const enc = encodeURIComponent

/** 服务端可能直接返回 Routine，也可能包一层 `{ routine }` */
const unwrapRoutine = (r: unknown): Routine => ((r as { routine?: Routine } | null)?.routine ?? (r as Routine))

export class HttpRoutinesTransport implements RoutinesTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new RoutinesApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new RoutinesApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }
  private path = (ref: string) => `/v1/routines/${enc(ref)}`

  async list() {
    const r = await this.call<Partial<RoutineList>>('/v1/routines')
    const items = Array.isArray(r.items) ? r.items : []
    return { items, total: typeof r.total === 'number' ? r.total : items.length }
  }
  async get(ref: string) {
    return unwrapRoutine(await this.call(this.path(ref)))
  }
  async create(input: RoutineCreateInput, opts: { idempotencyKey?: string } = {}) {
    return unwrapRoutine(await this.call('/v1/routines', { method: 'POST', body: input, ...(opts.idempotencyKey ? { headers: { 'Idempotency-Key': opts.idempotencyKey } } : {}) }))
  }
  async patch(ref: string, patch: RoutinePatch, revision: number) {
    return unwrapRoutine(await this.call(this.path(ref), { method: 'PATCH', body: patch, headers: { 'If-Match': String(revision) } }))
  }
  async remove(ref: string) {
    await this.call(this.path(ref), { method: 'DELETE' })
  }
  runNow(ref: string) {
    return this.call<RoutineFireResponse>(`${this.path(ref)}/run`, { method: 'POST', body: {} })
  }
  async pause(ref: string) {
    return unwrapRoutine(await this.call(`${this.path(ref)}/pause`, { method: 'POST', body: {} }))
  }
  async resume(ref: string) {
    return unwrapRoutine(await this.call(`${this.path(ref)}/resume`, { method: 'POST', body: {} }))
  }
  async firings(ref: string, q: { limit?: number } = {}) {
    const r = await this.call<Partial<RoutineFiringList>>(`${this.path(ref)}/firings${q.limit ? `?limit=${q.limit}` : ''}`)
    const items = Array.isArray(r.items) ? r.items : []
    return { items, total: typeof r.total === 'number' ? r.total : items.length }
  }
  preview(trigger: RoutineTrigger) {
    return this.call<RoutinePreview>('/v1/routines/preview', { method: 'POST', body: { trigger } })
  }
  rotateToken(ref: string) {
    return this.call<RoutineRotateTokenResponse>(`${this.path(ref)}/rotate-token`, { method: 'POST', body: {} })
  }
}

export function createRoutinesTransport(opts: { baseUrl?: string } = {}): RoutinesTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpRoutinesTransport(baseUrl)
}
