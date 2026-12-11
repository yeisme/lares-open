/**
 * Social WorkOS V3 Intelligence Core contracts (`intelligence_v3`, `browser_copilot_v1`, `federation_bridge_v1`):
 * Temporal memory graph, ContextPack, independent verifier stamps, guarded event watchers,
 * browser human-in-the-loop copilot, and A2A guest passes.
 * All parsers are fail-closed: unknown enums fall back to safe defaults, secret-like strings are stripped,
 * and `locked=true` redacts private text to `LOCKED_PREVIEW`.
 */
import { LOCKED_PREVIEW, looksSecret } from './social-workos'

export const INTELLIGENCE_V3_CAPABILITY = 'intelligence_v3' as const
export const BROWSER_COPILOT_CAPABILITY = 'browser_copilot_v1' as const
export const FEDERATION_BRIDGE_CAPABILITY = 'federation_bridge_v1' as const

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const asRec = (v: unknown): Record<string, unknown> => (isRec(v) ? v : {})
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
const safeStr = (v: unknown, max = 300): string => {
  if (typeof v !== 'string') return ''
  const trimmed = v.trim()
  if (!trimmed || looksSecret(trimmed)) return ''
  return trimmed.slice(0, max)
}
const safeInt = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : fallback

// ---------------------------------------------------------------- 1. Temporal Memory & ContextPack
export const TEMPORAL_FACT_STATUSES = ['active', 'superseded', 'contested'] as const
export type TemporalFactStatus = (typeof TEMPORAL_FACT_STATUSES)[number]

export interface TemporalFactView {
  fact_ref: string
  space_ref: string
  topic: string
  status: TemporalFactStatus
  text: string
  valid_from: string
  valid_until?: string
  superseded_by?: string
  redacted_preview?: string
}

export function parseTemporalFact(raw: unknown, locked = false): TemporalFactView {
  const r = asRec(raw)
  const preview = safeStr(r.redacted_preview, 120) || undefined
  const body = locked ? '' : safeStr(r.text, 500)
  return {
    fact_ref: safeStr(r.fact_ref, 80) || 'fact_unknown',
    space_ref: safeStr(r.space_ref, 80),
    topic: safeStr(r.topic, 80) || 'general',
    status: pick(TEMPORAL_FACT_STATUSES, r.status, 'superseded'),
    text: locked ? (preview ?? LOCKED_PREVIEW) : body,
    valid_from: safeStr(r.valid_from, 64),
    ...(safeStr(r.valid_until, 64) ? { valid_until: safeStr(r.valid_until, 64) } : {}),
    ...(safeStr(r.superseded_by, 80) ? { superseded_by: safeStr(r.superseded_by, 80) } : {}),
    ...(preview ? { redacted_preview: preview } : {}),
  }
}

export function parseTemporalFactList(raw: unknown): { facts: TemporalFactView[]; locked: boolean } {
  const r = asRec(raw)
  const locked = r.locked === true
  const facts = asArr(r.facts).map((item) => parseTemporalFact(item, locked))
  return { facts, locked }
}

export interface ContextPackView {
  schema: 'assistant.context_pack.v1'
  space_ref: string
  max_bytes: number
  byte_length: number
  active_facts: Array<{ fact_ref: string; topic: string; text: string; valid_from: string }>
  taste_rules: string[]
  chemistry_notes: string[]
  serialized_prompt: string
}

export function parseContextPack(raw: unknown): ContextPackView {
  const r = asRec(raw)
  return {
    schema: 'assistant.context_pack.v1',
    space_ref: safeStr(r.space_ref, 80),
    max_bytes: safeInt(r.max_bytes, 256, 8192, 2048),
    byte_length: safeInt(r.byte_length, 0, 8192, 0),
    active_facts: asArr(r.active_facts).map((x) => {
      const f = asRec(x)
      return {
        fact_ref: safeStr(f.fact_ref, 80),
        topic: safeStr(f.topic, 80),
        text: safeStr(f.text, 500),
        valid_from: safeStr(f.valid_from, 64),
      }
    }),
    taste_rules: asArr(r.taste_rules).map((t) => safeStr(t, 240)).filter(Boolean),
    chemistry_notes: asArr(r.chemistry_notes).map((c) => safeStr(c, 240)).filter(Boolean),
    serialized_prompt: safeStr(r.serialized_prompt, 4096),
  }
}

// ---------------------------------------------------------------- 2. Independent Verifier
export const VERIFIER_VERDICTS = ['verified', 'rework', 'needs_human'] as const
export type VerifierVerdict = (typeof VERIFIER_VERDICTS)[number]
export const VERIFIER_CHECKS = ['citation', 'budget', 'consistency', 'taste'] as const
export type VerifierCheckName = (typeof VERIFIER_CHECKS)[number]

export interface VerifierReceiptView {
  receipt_ref: string
  target_kind: 'mission' | 'deliverable' | 'group'
  target_ref: string
  group_ref?: string
  author_ref: string
  reviewer_ref: string
  round: number
  checks: Record<VerifierCheckName, boolean>
  verdict: VerifierVerdict
  failed: VerifierCheckName[]
  notes?: string
  at: string
}

export function parseVerifierReceipt(raw: unknown, locked = false): VerifierReceiptView {
  const r = asRec(raw)
  const c = asRec(r.checks)
  const checks: Record<VerifierCheckName, boolean> = {
    citation: c.citation === true,
    budget: c.budget === true,
    consistency: c.consistency === true,
    taste: c.taste === true,
  }
  const failed = asArr(r.failed).filter(
    (x): x is VerifierCheckName => typeof x === 'string' && (VERIFIER_CHECKS as readonly string[]).includes(x),
  )
  const notes = locked ? LOCKED_PREVIEW : safeStr(r.notes, 300)
  return {
    receipt_ref: safeStr(r.receipt_ref, 80) || 'vrf_unknown',
    target_kind: pick(['mission', 'deliverable', 'group'] as const, r.target_kind, 'deliverable'),
    target_ref: safeStr(r.target_ref, 80),
    ...(safeStr(r.group_ref, 80) ? { group_ref: safeStr(r.group_ref, 80) } : {}),
    author_ref: safeStr(r.author_ref, 80),
    reviewer_ref: safeStr(r.reviewer_ref, 80),
    round: safeInt(r.round, 1, 10, 1),
    checks,
    verdict: pick(VERIFIER_VERDICTS, r.verdict, 'rework'),
    failed,
    ...(notes ? { notes } : {}),
    at: safeStr(r.at, 64),
  }
}

export function parseVerifierReceiptList(raw: unknown): VerifierReceiptView[] {
  const r = asRec(raw)
  const locked = r.locked === true
  return asArr(r.receipts ?? raw).map((x) => parseVerifierReceipt(x, locked))
}

// ---------------------------------------------------------------- 3. Event Watchers
export const WATCHER_SOURCES_V3 = ['mail', 'calendar', 'hotlist', 'drivebridge', 'webhook'] as const
export type WatcherSourceV3 = (typeof WATCHER_SOURCES_V3)[number]

export interface WatcherEventView {
  event_ref: string
  watcher_ref: string
  space_ref: string
  source: WatcherSourceV3
  autonomy_ceiling: 0 | 1
  summary: string
  triggered_at: string
  cooldown_seconds: number
  draft_ref: string
}

export function parseWatcherEvent(raw: unknown, locked = false): WatcherEventView {
  const r = asRec(raw)
  return {
    event_ref: safeStr(r.event_ref, 80) || 'wake_unknown',
    watcher_ref: safeStr(r.watcher_ref, 80) || 'wch_default',
    space_ref: safeStr(r.space_ref, 80),
    source: pick(WATCHER_SOURCES_V3, r.source, 'mail'),
    autonomy_ceiling: r.autonomy_ceiling === 0 ? 0 : 1,
    summary: locked ? (safeStr(r.redacted_preview, 120) || LOCKED_PREVIEW) : safeStr(r.summary, 260),
    triggered_at: safeStr(r.triggered_at, 64),
    cooldown_seconds: safeInt(r.cooldown_seconds, 60, 86400, 60),
    draft_ref: safeStr(r.draft_ref, 80),
  }
}

export function parseWatcherEventList(raw: unknown): WatcherEventView[] {
  const r = asRec(raw)
  const locked = r.locked === true
  return asArr(r.events ?? raw).map((x) => parseWatcherEvent(x, locked))
}

// ---------------------------------------------------------------- 4. Browser Copilot & Federation
export const TAKEOVER_REASONS = ['captcha', 'login_wall', 'mfa', 'ambiguous_element', 'user_requested'] as const
export type TakeoverReason = (typeof TAKEOVER_REASONS)[number]

export interface BrowserTakeoverView {
  takeover_ref: string
  space_ref: string
  group_ref?: string
  reason: TakeoverReason
  domain?: string
  note?: string
  status: 'pending' | 'resumed'
  requested_at: string
  resumed_at?: string
}

export interface BrowserPlaybookView {
  playbook_ref: string
  space_ref: string
  title: string
  executable_code: false
  manifest_digest: string
  step_count: number
  created_at: string
}

export interface BrowserCopilotSnapshot {
  takeovers: BrowserTakeoverView[]
  playbooks: BrowserPlaybookView[]
  locked: boolean
}

export function parseBrowserTakeover(raw: unknown, locked = false): BrowserTakeoverView {
  const r = asRec(raw)
  const domain = safeStr(r.domain, 120)
  const note = locked ? LOCKED_PREVIEW : safeStr(r.note, 200)
  return {
    takeover_ref: safeStr(r.takeover_ref, 80) || 'btko_unknown',
    space_ref: safeStr(r.space_ref, 80),
    ...(safeStr(r.group_ref, 80) ? { group_ref: safeStr(r.group_ref, 80) } : {}),
    reason: pick(TAKEOVER_REASONS, r.reason, 'login_wall'),
    ...(domain ? { domain } : {}),
    ...(note ? { note } : {}),
    status: r.status === 'resumed' ? 'resumed' : 'pending',
    requested_at: safeStr(r.requested_at, 64),
    ...(safeStr(r.resumed_at, 64) ? { resumed_at: safeStr(r.resumed_at, 64) } : {}),
  }
}

export function parseBrowserPlaybook(raw: unknown, locked = false): BrowserPlaybookView {
  const r = asRec(raw)
  return {
    playbook_ref: safeStr(r.playbook_ref, 80) || 'bpb_unknown',
    space_ref: safeStr(r.space_ref, 80),
    title: locked ? LOCKED_PREVIEW : (safeStr(r.title, 100) || '浏览器示范 SOP'),
    executable_code: false,
    manifest_digest: safeStr(r.manifest_digest, 120),
    step_count: asArr(r.steps).length,
    created_at: safeStr(r.created_at, 64),
  }
}

export function parseBrowserCopilotSnapshot(raw: unknown): BrowserCopilotSnapshot {
  const r = asRec(raw)
  const locked = r.locked === true
  return {
    takeovers: asArr(r.takeovers).map((x) => parseBrowserTakeover(x, locked)),
    playbooks: asArr(r.playbooks).map((x) => parseBrowserPlaybook(x, locked)),
    locked,
  }
}

export interface GuestPassView {
  pass_ref: string
  space_ref: string
  group_ref: string
  guest_label: string
  autonomy_ceiling: 0 | 1
  max_turns: number
  used_turns: number
  expires_at: string
  revoked: boolean
  status: 'active' | 'revoked' | 'expired' | 'exhausted'
}

export function parseGuestPass(raw: unknown, locked = false): GuestPassView {
  const r = asRec(raw)
  return {
    pass_ref: safeStr(r.pass_ref, 80) || 'gpass_unknown',
    space_ref: safeStr(r.space_ref, 80),
    group_ref: safeStr(r.group_ref, 80),
    guest_label: locked ? LOCKED_PREVIEW : (safeStr(r.guest_label, 80) || 'guest'),
    autonomy_ceiling: r.autonomy_ceiling === 0 ? 0 : 1,
    max_turns: safeInt(r.max_turns, 1, 20, 3),
    used_turns: safeInt(r.used_turns, 0, 20, 0),
    expires_at: safeStr(r.expires_at, 64),
    revoked: r.revoked === true,
    status: pick(['active', 'revoked', 'expired', 'exhausted'] as const, r.status, 'revoked'),
  }
}

export function parseGuestPassList(raw: unknown): GuestPassView[] {
  const r = asRec(raw)
  const locked = r.locked === true
  return asArr(r.passes ?? raw).map((x) => parseGuestPass(x, locked))
}
