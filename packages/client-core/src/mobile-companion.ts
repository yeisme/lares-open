export type MobileHostConnectionMode = 'lan' | 'e2ee_relay' | 'reconnecting' | 'offline'

export interface MobileHostNode {
  id: string
  name: string
  mode: MobileHostConnectionMode
  activeAgents: number
  latencyMs?: number
  os?: string
}

export interface MobileSyncCursorSnapshot {
  since_seq: number
  needs_full_resync: boolean
  last_synced_at: string | null
}

/**
 * 移动端事件流单调游标（`since_seq`）：
 * - 只单调递增，防止乱序/重复帧回退游标
 * - 遇到服务端 `410 cursor_expired` 时标记 `needs_full_resync` 并将游标归零等待全量快照重建
 */
export class MobileSyncCursor {
  private seq: number
  private needsResync = false
  private lastSyncedAt: string | null = null

  constructor(initialSeq = 0) {
    this.seq = Number.isFinite(initialSeq) && initialSeq >= 0 ? Math.floor(initialSeq) : 0
  }

  current(): number {
    return this.seq
  }

  snapshot(): MobileSyncCursorSnapshot {
    return {
      since_seq: this.seq,
      needs_full_resync: this.needsResync,
      last_synced_at: this.lastSyncedAt,
    }
  }

  advance(nextSeq: number, at = new Date().toISOString()): boolean {
    if (!Number.isFinite(nextSeq) || nextSeq <= this.seq) return false
    this.seq = Math.floor(nextSeq)
    this.needsResync = false
    this.lastSyncedAt = at
    return true
  }

  markCursorExpired(): void {
    this.seq = 0
    this.needsResync = true
  }

  ackFullResync(newSeq: number, at = new Date().toISOString()): void {
    this.seq = Number.isFinite(newSeq) && newSeq >= 0 ? Math.floor(newSeq) : 0
    this.needsResync = false
    this.lastSyncedAt = at
  }
}

/**
 * 识别控制面 HTTP 423 锁屏 / 生物识别门禁错误（Fail-Closed，绝不静默吞错或绕过）。
 */
export function isBiometricLockedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as Record<string, unknown>
  if (rec.status === 423 || rec.http_status === 423) return true
  const code = typeof rec.code === 'string' ? rec.code.toLowerCase() : ''
  if (code === 'device_locked' || code === 'biometric_locked' || code === 'locked') return true
  const msg = typeof rec.message === 'string' ? rec.message : ''
  return /\b423\b|device_locked|biometric_locked/i.test(msg)
}
