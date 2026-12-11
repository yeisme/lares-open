/**
 * `/btw` ephemeral side-question runner (Mira v7).
 *
 * INVARIANT: a /btw question never pollutes the main session's context. It receives a
 * frozen, read-only context snapshot and an isolated "answer" function; it has no
 * handle to the main session and cannot write to it. The response carries
 * `pollutes_main_context: false` as a literal, and `promoteToSubagent()` is the only
 * sanctioned way for a /btw to grow into work that *does* touch the main line.
 */
import {
  BtwEphemeralRequestSchema,
  BtwEphemeralResponseSchema,
  type BtwEphemeralResponse,
} from '../../../packages/contracts/src/mira-orchestration.js'

/** Accepts the request BEFORE defaults are applied (zod input): fast_model and include_context_snapshot are optional. */
export type BtwEphemeralRequestInput = {
  session_id: string
  question: string
  fast_model?: string
  include_context_snapshot?: boolean
}

export const BTW_SCHEMA = 'lares.btw_ephemeral.v1' as const
export const MAX_BTW_QUESTION_CHARS = 4000

/** Read-only view of the main session. Frozen at snapshot time; never updated. */
export type BtwContextSnapshot = {
  session_id: string
  readonly transcript: readonly { role: 'user' | 'assistant' | 'system'; text: string }[]
  readonly files_touched: readonly string[]
  readonly cwd?: string
  readonly branch?: string
  readonly diff_summary?: string
  readonly tokens?: { total: number; max: number }
  readonly captured_at: string
}

/** Deep-freezes a snapshot so no code path (including the answer fn) can mutate it. */
export function freezeSnapshot<T extends object>(snap: T): T {
  for (const v of Object.values(snap)) if (v && typeof v === 'object') freezeSnapshot(v as object)
  return Object.freeze(snap)
}

/** Builds an immutable snapshot from mutable session state. Copies; never aliases. */
export function snapshotContext(session: {
  session_id: string
  transcript?: Array<{ role: 'user' | 'assistant' | 'system'; text: string }>
  files_touched?: string[]
  cwd?: string
  branch?: string
  diff_summary?: string
  tokens?: { total: number; max: number }
  now?: () => string
}): BtwContextSnapshot {
  return freezeSnapshot({
    session_id: String(session.session_id),
    transcript: Object.freeze((session.transcript ?? []).slice(-40).map((t) => freezeSnapshot({ role: t.role, text: String(t.text).slice(0, 4000) }))),
    files_touched: Object.freeze([...new Set((session.files_touched ?? []).map(String))].slice(0, 200)),
    ...(session.cwd ? { cwd: String(session.cwd) } : {}),
    ...(session.branch ? { branch: String(session.branch) } : {}),
    ...(session.diff_summary ? { diff_summary: String(session.diff_summary).slice(0, 8000) } : {}),
    ...(session.tokens ? { tokens: freezeSnapshot({ total: session.tokens.total, max: session.tokens.max }) } : {}),
    captured_at: (session.now ?? (() => new Date().toISOString()))(),
  })
}

/** Isolated answer function. It only sees the snapshot + the question; returns text. */
export type BtwAnswerFn = (question: string, snapshot: BtwContextSnapshot, opts: { fast_model: string }) => Promise<string> | string

export type BtwRunDeps = {
  answer: BtwAnswerFn
  resolveModel?: (fast_model: string) => string
  now?: () => number
  id?: () => string
}

/** A fast, dependency-free default: echoes a bounded summary so the route works offline and in tests. */
export const fallbackBtwAnswer: BtwAnswerFn = async (question, snapshot) => {
  const files = snapshot.files_touched.length ? snapshot.files_touched.join(', ') : 'none'
  return `Offline answer (no fast model configured). Question: "${question.slice(0, 200)}". Context: ${snapshot.transcript.length} message(s), files touched: ${files}.`
}

export type BtwRunResult = { response: BtwEphemeralResponse; mutated_main_context: false }

/**
 * Runs one ephemeral side-question. The main session is referenced only by id; this
 * function never returns a writable handle to it and reports `mutated_main_context: false`.
 */
export async function runBtw(request: BtwEphemeralRequestInput, snapshot: BtwContextSnapshot, deps: BtwRunDeps): Promise<BtwRunResult> {
  const req = BtwEphemeralRequestSchema.parse(request)
  if (snapshot.session_id !== req.session_id) {
    throw new Error(`btw: snapshot session ${snapshot.session_id} does not match request session ${req.session_id}`)
  }
  const started = (deps.now ?? Date.now)()
  const modelUsed = deps.resolveModel ? deps.resolveModel(req.fast_model) : req.fast_model
  const view = req.include_context_snapshot ? snapshot : freezeSnapshot({ ...snapshot, transcript: Object.freeze([]), files_touched: Object.freeze([]) })
  const answer = String(await deps.answer(req.question, view, { fast_model: modelUsed })).slice(0, 20000)
  const latency = Math.max(0, (deps.now ?? Date.now)() - started)
  const response = BtwEphemeralResponseSchema.parse({
    schema: BTW_SCHEMA,
    btw_id: (deps.id ?? (() => `btw_${crypto.randomUUID().replaceAll('-', '')}`))(),
    session_id: req.session_id,
    question: req.question,
    answer,
    model_used: modelUsed,
    latency_ms: latency,
    pollutes_main_context: false,
    created_at: new Date(started).toISOString(),
  })
  return { response, mutated_main_context: false }
}

export type BtwPromotion = {
  ok: true
  promoted: true
  btw_id: string
  session_id: string
  /** Hand-off packet for the subagent execution tree; the main session is still not mutated. */
  handoff: { brief: string; role: 'btw_promoted'; depth: 1; question: string; answer: string }
  mutated_main_context: false
}

/**
 * Promotes a /btw exchange into a subagent brief. This is the sanctioned bridge from the
 * ephemeral plane to the execution plane: it returns a packet for `subagent-manager`
 * and still does not touch the main session's context.
 */
export function promoteToSubagent(response: BtwEphemeralResponse): BtwPromotion {
  const parsed = BtwEphemeralResponseSchema.parse(response)
  if (parsed.pollutes_main_context !== false) throw new Error('btw: refusing to promote a response that polluted the main context')
  return {
    ok: true,
    promoted: true,
    btw_id: parsed.btw_id,
    session_id: parsed.session_id,
    handoff: {
      role: 'btw_promoted',
      depth: 1,
      question: parsed.question,
      answer: parsed.answer,
      brief: `Follow up on side question: "${parsed.question.slice(0, 500)}"\n\nPreliminary answer:\n${parsed.answer.slice(0, 2000)}\n\nVerify and expand this into a complete result.`,
    },
    mutated_main_context: false,
  }
}

/** Utility for routes: validates and truncates a question before running. */
export function normalizeBtwQuestion(q: unknown): string {
  const s = String(q ?? '').trim()
  if (!s) throw new Error('btw: question is required')
  if (s.length > MAX_BTW_QUESTION_CHARS) throw new Error(`btw: question exceeds ${MAX_BTW_QUESTION_CHARS} chars`)
  if (s.includes('\x00')) throw new Error('btw: question contains a null byte')
  return s
}
