export const OFFLINE_OUTBOX_STORAGE_KEY = 'lares.mobile.offline_outbox.v1'
export const MOBILE_COMMANDS_ENDPOINT = '/v1/mobile/commands'

export type MobileCommandKind = 'approval' | 'prompt' | 'voice_followup' | 'host_switch' | 'custom'

export interface MobileCommandPayload {
  kind: MobileCommandKind
  targetHostId?: string
  body: Record<string, unknown>
}

export interface QueuedMobileCommand {
  id: string
  idempotencyKey: string
  endpoint: string
  payload: MobileCommandPayload
  createdAt: string
  attempts: number
  lastError?: string
}

export interface FlushResult {
  sent: number
  failed: number
  remaining: number
  stoppedOnError?: string
  biometricLocked?: boolean
}

export interface OutboxStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'statusText'>>

export interface EventTargetLike {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

export interface VisibilityTargetLike extends EventTargetLike {
  readonly visibilityState?: string
}

function hostGlobal(key: 'localStorage' | 'document'): unknown {
  try {
    const scope = globalThis as Record<string, unknown>
    return scope[key]
  } catch {
    return null
  }
}

function defaultStorage(): OutboxStorage | null {
  const candidate = hostGlobal('localStorage') as Partial<OutboxStorage> | null
  if (candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function') {
    return candidate as OutboxStorage
  }
  return null
}

/** 生成固定幂等键：优先 crypto.randomUUID，降级到时间戳+随机串 */
export function createIdempotencyKey(prefix = 'mob'): string {
  const randomUuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : null
  if (randomUuid) return `${prefix}_${randomUuid}`
  const rand = Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${rand}`
}

function isValidQueuedItem(raw: unknown): raw is QueuedMobileCommand {
  if (!raw || typeof raw !== 'object') return false
  const r = raw as Record<string, unknown>
  return (
    typeof r.id === 'string' &&
    typeof r.idempotencyKey === 'string' &&
    typeof r.endpoint === 'string' &&
    typeof r.createdAt === 'string' &&
    typeof r.attempts === 'number' &&
    Boolean(r.payload && typeof r.payload === 'object')
  )
}

/**
 * 共享移动端离线指令发件箱（Web PWA + Capacitor + @pa/mobile 复用）：
 * - 保留存储键 `lares.mobile.offline_outbox.v1`
 * - 入队即持久化并生成固定 Idempotency-Key（重放绝不换键）
 * - 严格 FIFO 按序 flush 到 POST /v1/mobile/commands；遇到 HTTP 423 生物识别锁屏或网络失败即刻停发保序
 */
export class OfflineOutbox {
  private readonly storageKey: string
  private readonly storage: OutboxStorage | null
  private readonly endpoint: string
  private items: QueuedMobileCommand[] = []
  private readonly listeners = new Set<() => void>()
  private flushing = false

  constructor(options?: { storageKey?: string; storage?: OutboxStorage | null; endpoint?: string }) {
    this.storageKey = options?.storageKey ?? OFFLINE_OUTBOX_STORAGE_KEY
    this.storage = options && 'storage' in options ? (options.storage ?? null) : defaultStorage()
    this.endpoint = options?.endpoint ?? MOBILE_COMMANDS_ENDPOINT
    this.items = this.load()
  }

  private load(): QueuedMobileCommand[] {
    if (!this.storage) return []
    try {
      const raw = this.storage.getItem(this.storageKey)
      if (!raw) return []
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      return parsed.filter(isValidQueuedItem)
    } catch {
      return []
    }
  }

  private persist(): void {
    if (!this.storage) return
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.items))
    } catch {
      // 存储配额满或隐私模式禁用时保持内存态，不抛出阻断交互
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }

  list(): readonly QueuedMobileCommand[] {
    return this.items
  }

  size(): number {
    return this.items.length
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  enqueue(
    payload: MobileCommandPayload,
    opts?: { idempotencyKey?: string; endpoint?: string; createdAt?: string },
  ): QueuedMobileCommand {
    const item: QueuedMobileCommand = {
      id: createIdempotencyKey('cmd'),
      idempotencyKey: opts?.idempotencyKey ?? createIdempotencyKey('idem'),
      endpoint: opts?.endpoint ?? this.endpoint,
      payload,
      createdAt: opts?.createdAt ?? new Date().toISOString(),
      attempts: 0,
    }
    this.items = [...this.items, item]
    this.persist()
    this.emit()
    return item
  }

  remove(id: string): boolean {
    const next = this.items.filter((item) => item.id !== id)
    if (next.length === this.items.length) return false
    this.items = next
    this.persist()
    this.emit()
    return true
  }

  clear(): void {
    if (this.items.length === 0) return
    this.items = []
    this.persist()
    this.emit()
  }

  async flush(fetchImpl?: FetchLike): Promise<FlushResult> {
    if (this.flushing) {
      return { sent: 0, failed: 0, remaining: this.items.length }
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { sent: 0, failed: 0, remaining: this.items.length, stoppedOnError: 'offline' }
    }
    const doFetch: FetchLike | null = fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null)
    if (!doFetch) {
      return { sent: 0, failed: 0, remaining: this.items.length, stoppedOnError: 'fetch_unavailable' }
    }

    this.flushing = true
    let sent = 0
    let failed = 0
    let stoppedOnError: string | undefined
    let biometricLocked = false

    try {
      while (this.items.length > 0) {
        const head = this.items[0]!
        try {
          const res = await doFetch(head.endpoint, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'Idempotency-Key': head.idempotencyKey,
            },
            body: JSON.stringify({
              id: head.id,
              created_at: head.createdAt,
              kind: head.payload.kind,
              target_host_id: head.payload.targetHostId,
              body: head.payload.body,
            }),
          })
          if (!res.ok) {
            const errMsg = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`
            if (res.status === 423) biometricLocked = true
            this.items = [
              { ...head, attempts: head.attempts + 1, lastError: errMsg },
              ...this.items.slice(1),
            ]
            this.persist()
            this.emit()
            failed += 1
            stoppedOnError = errMsg
            break
          }
          this.items = this.items.slice(1)
          this.persist()
          this.emit()
          sent += 1
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : 'network_error'
          this.items = [
            { ...head, attempts: head.attempts + 1, lastError: errMsg },
            ...this.items.slice(1),
          ]
          this.persist()
          this.emit()
          failed += 1
          stoppedOnError = errMsg
          break
        }
      }
    } finally {
      this.flushing = false
    }

    return {
      sent,
      failed,
      remaining: this.items.length,
      ...(stoppedOnError ? { stoppedOnError } : {}),
      ...(biometricLocked ? { biometricLocked: true } : {}),
    }
  }

  attachAutoFlush(
    options?: {
      targetWindow?: EventTargetLike
      targetDocument?: VisibilityTargetLike
      fetchImpl?: FetchLike
    },
  ): () => void {
    const scope = globalThis as Partial<EventTargetLike>
    const fallbackWin =
      typeof scope.addEventListener === 'function' && typeof scope.removeEventListener === 'function'
        ? (scope as EventTargetLike)
        : null
    const rawDoc = hostGlobal('document') as Partial<VisibilityTargetLike> | null
    const fallbackDoc =
      rawDoc && typeof rawDoc.addEventListener === 'function' && typeof rawDoc.removeEventListener === 'function'
        ? (rawDoc as VisibilityTargetLike)
        : null
    const win = options?.targetWindow ?? fallbackWin
    const doc = options?.targetDocument ?? fallbackDoc
    const onOnline = () => {
      if (this.items.length > 0) void this.flush(options?.fetchImpl)
    }
    const onVisibilityChange = () => {
      if (doc?.visibilityState === 'visible' && this.items.length > 0) {
        void this.flush(options?.fetchImpl)
      }
    }
    win?.addEventListener('online', onOnline)
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      win?.removeEventListener('online', onOnline)
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }
}
