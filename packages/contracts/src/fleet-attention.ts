import type { FleetThread } from './fleet'

/**
 * Isomorphic deterministic attention triage ranking (inspired by dsh-fleet's ATTENTION_GROUPS).
 * Used identically on Hub and clients so roster order never jumps across reconnects or restarts.
 */
export const ATTENTION_GROUPS = [
  'needs_you',
  'unread',
  'stalled',
  'running',
  'unknown',
  'read',
  'idle',
  'inactive',
] as const

export type AttentionGroup = (typeof ATTENTION_GROUPS)[number]

export const ATTENTION_RANK: Record<AttentionGroup, number> = {
  needs_you: 0,
  unread: 1,
  stalled: 2,
  running: 3,
  unknown: 4,
  read: 5,
  idle: 6,
  inactive: 7,
}

export const STALLED_THRESHOLD_MS = 180_000

const stableCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export function isThreadStalled(thread: FleetThread, nowMs = Date.now()): boolean {
  if (thread.status !== 'running') return false
  if (thread.stalled === true) return true
  if (!thread.output_at) return false
  const ts = Date.parse(thread.output_at)
  return Number.isFinite(ts) && nowMs - ts > STALLED_THRESHOLD_MS
}

export function isThreadUnread(thread: FleetThread, seenCursors?: Readonly<Record<string, number>>): boolean {
  if (thread.status !== 'reported') return false
  if (!seenCursors) return true
  const seq = thread.completion_seq ?? thread.revision
  if (seq === undefined) return true
  const seen = seenCursors[thread.thread_ref] ?? 0
  return seq > seen
}

export function attentionGroupOf(
  thread: FleetThread,
  seenCursors?: Readonly<Record<string, number>>,
  nowMs = Date.now(),
): AttentionGroup {
  if (thread.status === 'needs_you') return 'needs_you'
  if (thread.status === 'reported') return isThreadUnread(thread, seenCursors) ? 'unread' : 'read'
  if (thread.status === 'running') return isThreadStalled(thread, nowMs) ? 'stalled' : 'running'
  if (thread.status === 'unknown') return 'unknown'
  if (thread.status === 'settled') return 'read'
  if (thread.status === 'idle') return 'idle'
  return 'inactive'
}

export function needsHumanAttention(
  thread: FleetThread,
  seenCursors?: Readonly<Record<string, number>>,
  nowMs = Date.now(),
): boolean {
  const g = attentionGroupOf(thread, seenCursors, nowMs)
  return g === 'needs_you' || g === 'unread' || g === 'stalled'
}

function sinceMs(thread: FleetThread): number {
  const raw = thread.state_since ?? thread.updated_at ?? thread.created_at
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER
}

/**
 * Deterministically ranks threads by attention urgency:
 * 1. AttentionGroup rank (needs_you > unread > stalled > running > unknown > read > idle > inactive)
 * 2. Longest waiting in current state first (earliest state_since)
 * 3. Locale-pinned numeric collator on thread_ref so rows never jitter across restarts
 */
export function rankAttentionThreads(
  threads: readonly FleetThread[],
  seenCursors?: Readonly<Record<string, number>>,
  nowMs = Date.now(),
): FleetThread[] {
  return [...threads].sort((a, b) => {
    const ga = ATTENTION_RANK[attentionGroupOf(a, seenCursors, nowMs)]
    const gb = ATTENTION_RANK[attentionGroupOf(b, seenCursors, nowMs)]
    if (ga !== gb) return ga - gb
    const sa = sinceMs(a)
    const sb = sinceMs(b)
    if (sa !== sb) return sa - sb
    return stableCollator.compare(a.thread_ref, b.thread_ref)
  })
}

/**
 * Returns the next thread needing human attention (cycling past currentRef),
 * powering the global Cmd+Opt+A attention-jump shortcut.
 */
export function findNextAttentionThread(
  threads: readonly FleetThread[],
  currentRef: string | null | undefined,
  seenCursors?: Readonly<Record<string, number>>,
  nowMs = Date.now(),
): FleetThread | undefined {
  const ranked = rankAttentionThreads(threads, seenCursors, nowMs).filter((t) =>
    needsHumanAttention(t, seenCursors, nowMs),
  )
  if (ranked.length === 0) return undefined
  if (!currentRef) return ranked[0]
  const idx = ranked.findIndex((t) => t.thread_ref === currentRef)
  if (idx < 0) return ranked[0]
  return ranked[(idx + 1) % ranked.length]
}
