import { describe, expect, it } from 'vitest'
import {
  MOBILE_COMMANDS_ENDPOINT,
  MobileSyncCursor,
  OFFLINE_OUTBOX_STORAGE_KEY,
  OfflineOutbox,
  isBiometricLockedError,
  type OutboxStorage,
} from '../src'

function memoryStorage(): OutboxStorage & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v)
    },
  }
}

describe('W18-1 shared mobile companion core', () => {
  it('persists FIFO OfflineOutbox with stable Idempotency-Key and stops on HTTP 423 biometric lock', async () => {
    const storage = memoryStorage()
    const outbox = new OfflineOutbox({ storage })
    const first = outbox.enqueue({ kind: 'approval', body: { intent: 'i1', decision: 'approve' } })
    const second = outbox.enqueue({ kind: 'prompt', body: { text: 'follow up' } })

    expect(storage.data.has(OFFLINE_OUTBOX_STORAGE_KEY)).toBe(true)
    expect(first.endpoint).toBe(MOBILE_COMMANDS_ENDPOINT)

    const seenKeys: string[] = []
    let calls = 0
    const lockedRes = await outbox.flush(async (_url, init) => {
      calls += 1
      seenKeys.push(String((init?.headers as Record<string, string>)['Idempotency-Key']))
      return { ok: false, status: 423, statusText: 'Locked' }
    })

    expect(lockedRes.biometricLocked).toBe(true)
    expect(lockedRes.sent).toBe(0)
    expect(lockedRes.remaining).toBe(2)
    expect(calls).toBe(1)

    // Retry keeps exact same Idempotency-Key and drains strictly FIFO
    const okRes = await outbox.flush(async (_url, init) => {
      seenKeys.push(String((init?.headers as Record<string, string>)['Idempotency-Key']))
      return { ok: true, status: 200, statusText: 'OK' }
    })
    expect(okRes.sent).toBe(2)
    expect(okRes.remaining).toBe(0)
    expect(seenKeys).toEqual([first.idempotencyKey, first.idempotencyKey, second.idempotencyKey])
  })

  it('tracks monotonic since_seq cursor and resets cleanly on cursor_expired', () => {
    const cursor = new MobileSyncCursor(5)
    expect(cursor.current()).toBe(5)
    expect(cursor.advance(3)).toBe(false)
    expect(cursor.current()).toBe(5)
    expect(cursor.advance(12, '2026-12-06T12:00:00Z')).toBe(true)
    expect(cursor.current()).toBe(12)

    cursor.markCursorExpired()
    expect(cursor.snapshot()).toMatchObject({ since_seq: 0, needs_full_resync: true })

    cursor.ackFullResync(20, '2026-12-06T12:01:00Z')
    expect(cursor.snapshot()).toEqual({
      since_seq: 20,
      needs_full_resync: false,
      last_synced_at: '2026-12-06T12:01:00Z',
    })
  })

  it('detects HTTP 423 and device_locked/biometric_locked errors fail-closed', () => {
    expect(isBiometricLockedError({ status: 423 })).toBe(true)
    expect(isBiometricLockedError({ http_status: 423 })).toBe(true)
    expect(isBiometricLockedError({ code: 'device_locked' })).toBe(true)
    expect(isBiometricLockedError(new Error('HTTP 423 Locked'))).toBe(true)
    expect(isBiometricLockedError({ status: 500, code: 'internal_error' })).toBe(false)
  })
})
