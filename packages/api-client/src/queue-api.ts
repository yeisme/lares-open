import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'

/** 队列 / 并发 / 改派（后端 frontend-queue-concurrency-contract）。旧控制面 404，调用方按 unavailable 处理 */
export const QUEUE_PRIORITIES = [100, 80, 70, 40, 20] as const
export type QueuePriority = (typeof QUEUE_PRIORITIES)[number]

export interface QueueRunItem {
  run_ref: string
  status: string
  queue_state?: string
  priority: number
  enqueued_at?: string
  /** 拿到并行位、真正开跑的时间；旧控制面不给时界面退回排队时间 */
  started_at?: string | null
  created_at?: string
  todo_ref?: string
  /** 控制面没给任务标题时的演示用文案；界面优先用待办快照里的标题 */
  title?: string
}
export interface QueueLane {
  bot_ref: string
  display_name: string
  max_concurrent_runs: number
  queue_limit: number
  paused: boolean
  running: QueueRunItem[]
  queued: QueueRunItem[]
  free_slots: number
  queue_room: number
}
export interface QueueLanes {
  lanes: QueueLane[]
  global: { max_concurrent_runs: number | null; active_runs: number }
  limits: { max_bot_concurrency: number; max_bot_queue_limit: number; priorities: number[] }
}

export interface AssigneeSuggestion {
  bot_ref: string
  display_name: string
  score: number
  available: boolean
  lifecycle?: string
  success_rate: number | null
  running: number
  queued: number
  max_concurrent_runs: number
  queue_limit: number
  reasons: string[]
}
export interface SuggestAssignees {
  todo_ref: string
  current?: { kind: string; ref: string } | null
  suggestions: AssigneeSuggestion[]
}
export interface ReassignResult {
  assignee: { kind: 'bot' | 'team'; ref: string }
  previous_run: { run_ref: string; action: 'cancelled' | 'detached' } | null
  run_ref?: string
  status?: string
  replayed?: boolean
}
export interface BulkDispatchResult {
  assignee: { kind: 'bot' | 'team'; ref: string }
  dispatched: Array<{ todo_ref: string; run_ref?: string }>
  skipped: Array<{ todo_ref: string; reason: string }>
}

export class QueueApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
  }
}
/** 旧控制面没有这些路由（404/405/501）或连不上：界面显示「未开放」，不报错 */
export const isQueueUnsupported = (e: unknown): boolean => e instanceof QueueApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

export interface QueueTransport {
  lanes(): Promise<QueueLanes>
  setGlobalCap(cap: number | null): Promise<void>
  setConcurrency(botRef: string, patch: { max_concurrent_runs?: number; queue_limit?: number }): Promise<QueueLane>
  setPaused(botRef: string, paused: boolean): Promise<QueueLane>
  reorder(runRef: string, input: { priority?: QueuePriority; position?: 'front' | 'back' }): Promise<QueueRunItem>
  cancelQueued(runRef: string): Promise<QueueRunItem>
  reassign(todoRef: string, input: { assignee: { kind: 'bot' | 'team'; ref: string }; cancelPrevious?: boolean; cancelRunning?: boolean }): Promise<ReassignResult>
  bulkDispatch(todoRefs: string[], assignee: { kind: 'bot' | 'team'; ref: string }): Promise<BulkDispatchResult>
  suggest(todoRef: string, limit?: number): Promise<SuggestAssignees>
}

const newKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export class HttpQueueTransport implements QueueTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: { method?: string; body?: unknown; idempotent?: boolean } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.idempotent || (init.method && init.method !== 'GET') ? { 'Idempotency-Key': newKey() } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new QueueApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new QueueApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }
  private bot = (ref: string) => `/v1/bots/${encodeURIComponent(ref)}`
  private run = (ref: string) => `/v1/runs/${encodeURIComponent(ref)}/queue`
  private todo = (ref: string) => `/v1/todos/${encodeURIComponent(ref)}`

  lanes() {
    return this.call<QueueLanes>('/v1/queue/lanes')
  }
  async setGlobalCap(cap: number | null) {
    await this.call('/v1/queue/settings', { method: 'PUT', body: { global_max_concurrent_runs: cap } })
  }
  setConcurrency(botRef: string, patch: { max_concurrent_runs?: number; queue_limit?: number }) {
    return this.call<QueueLane>(`${this.bot(botRef)}/concurrency`, { method: 'PUT', body: patch })
  }
  setPaused(botRef: string, paused: boolean) {
    return this.call<QueueLane>(`${this.bot(botRef)}/queue/${paused ? 'pause' : 'resume'}`, { method: 'POST', body: {} })
  }
  reorder(runRef: string, input: { priority?: QueuePriority; position?: 'front' | 'back' }) {
    return this.call<QueueRunItem>(`${this.run(runRef)}/reorder`, { method: 'POST', body: input })
  }
  cancelQueued(runRef: string) {
    return this.call<QueueRunItem>(`${this.run(runRef)}/cancel`, { method: 'POST', body: {} })
  }
  reassign(todoRef: string, i: { assignee: { kind: 'bot' | 'team'; ref: string }; cancelPrevious?: boolean; cancelRunning?: boolean }) {
    return this.call<ReassignResult>(`${this.todo(todoRef)}/reassign`, {
      method: 'POST',
      idempotent: true,
      body: { assignee: i.assignee, cancel_previous: i.cancelPrevious ?? true, cancel_running: i.cancelRunning ?? false },
    })
  }
  bulkDispatch(todoRefs: string[], assignee: { kind: 'bot' | 'team'; ref: string }) {
    return this.call<BulkDispatchResult>('/v1/todos/bulk-dispatch', { method: 'POST', idempotent: true, body: { todo_refs: todoRefs, assignee } })
  }
  suggest(todoRef: string, limit = 6) {
    return this.call<SuggestAssignees>(`${this.todo(todoRef)}/suggest-assignees?limit=${limit}`)
  }
}

export function createQueueTransport(opts: { baseUrl?: string } = {}): QueueTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpQueueTransport(baseUrl)
}
