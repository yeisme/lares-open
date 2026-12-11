import { describe, expect, it } from 'vitest'
import {
  findNextAttentionThread,
  isThreadStalled,
  isThreadUnread,
  normalizeRuntimeRef,
  rankAttentionThreads,
  type FleetThread,
} from '../index'

function makeThread(overrides: Partial<FleetThread> & { thread_ref: string }): FleetThread {
  const now = new Date().toISOString()
  return {
    machine_ref: 'm_local',
    terminal_id: overrides.thread_ref,
    title: overrides.thread_ref,
    runtime: 'claude',
    status: 'idle',
    raw_status: 'idle',
    priority: 0,
    observability: 'connected',
    created_at: now,
    updated_at: now,
    ...overrides,
  }
}

describe('fleet-attention & runtime ref contracts', () => {
  it('ranks threads deterministically and cycles next attention items', () => {
    const now = Date.now()
    const tBlocked = makeThread({ thread_ref: 'w1:p10', status: 'needs_you', raw_status: 'blocked', state_since: new Date(now - 10_000).toISOString() })
    const tUnread = makeThread({ thread_ref: 'w1:p2', status: 'reported', raw_status: 'done', completion_seq: 3 })
    const tRead = makeThread({ thread_ref: 'w1:p3', status: 'reported', raw_status: 'done', completion_seq: 1 })
    const tStalled = makeThread({ thread_ref: 'w1:p4', status: 'running', raw_status: 'working', output_at: new Date(now - 240_000).toISOString() })
    const tRunning = makeThread({ thread_ref: 'w1:p5', status: 'running', raw_status: 'working', output_at: new Date(now - 5_000).toISOString() })
    const seen = { 'w1:p3': 1 }

    expect(isThreadStalled(tStalled, now)).toBe(true)
    expect(isThreadStalled(tRunning, now)).toBe(false)
    expect(isThreadUnread(tUnread, seen)).toBe(true)
    expect(isThreadUnread(tRead, seen)).toBe(false)

    const ranked = rankAttentionThreads([tRunning, tRead, tStalled, tUnread, tBlocked], seen, now)
    expect(ranked.map((t) => t.thread_ref)).toEqual(['w1:p10', 'w1:p2', 'w1:p4', 'w1:p5', 'w1:p3'])

    expect(findNextAttentionThread(ranked, null, seen, now)?.thread_ref).toBe('w1:p10')
    expect(findNextAttentionThread(ranked, 'w1:p10', seen, now)?.thread_ref).toBe('w1:p2')
    expect(findNextAttentionThread(ranked, 'w1:p2', seen, now)?.thread_ref).toBe('w1:p4')
    expect(findNextAttentionThread(ranked, 'w1:p4', seen, now)?.thread_ref).toBe('w1:p10')
  })

  it('canonicalizes legacy unprefixed runtime refs', () => {
    expect(normalizeRuntimeRef('herdr_core')).toBe('rt_herdr_core')
    expect(normalizeRuntimeRef('codex')).toBe('rt_codex')
    expect(normalizeRuntimeRef('claude_code')).toBe('rt_claude_code')
    expect(normalizeRuntimeRef('rt_herdr_core')).toBe('rt_herdr_core')
  })
})
