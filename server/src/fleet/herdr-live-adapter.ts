/**
 * Herdr live adapter: discovers local Herdr agents/panes and projects their terminals
 * into Mira sessions, folded transcript steps and 1-Tap CLI prompt cards.
 *
 * Everything here talks to the REAL local Herdr through its CLI (`herdr agent list`,
 * `herdr agent read`, `herdr agent send-keys`, `herdr agent prompt`). The process
 * runner is injected so the projection logic is unit-testable without a Herdr install;
 * there is no mock fallback — when Herdr is absent the adapter says so honestly and the
 * routes return an empty, well-formed session list.
 *
 * Herdr CLI facts this adapter relies on (verified against herdr 0.9.5):
 *   - `agent list` / `agent get` print a JSON envelope `{"id":..,"type":..,"result":{..}}`.
 *   - Errors are ALSO JSON (`{"error":{"code","message"}}`) and still exit 0, so the body
 *     is inspected, never just the exit code.
 *   - `agent read` prints raw terminal text (not JSON). `--lines` is a byte slice, so the
 *     first/last bytes may split a multi-byte UTF-8 glyph; the text is re-decoded safely.
 *   - `agent prompt` is refused with `agent_blocked` while the agent is blocked — which is
 *     exactly when a numbered 1-Tap choice must be sent with `send-keys` instead.
 */
import { spawn } from 'node:child_process';
import { parseHerdrTranscript, type HerdrTranscript, type TranscriptStep } from './herdr-transcript-parser.js';
import type { InteractiveCliPrompt } from '../../../packages/contracts/src/mira-orchestration.js';

export type HerdrRunResult = { ok: boolean; code: number; stdout: string; stderr: string }

/** Injectable process runner. Receives the full argv (after the binary name) and never throws. */
export type HerdrRunner = (args: string[]) => Promise<HerdrRunResult>

export const HERDR_BIN = 'herdr'
export const HERDR_TIMEOUT_MS = 8000
/** Upper bound on terminal history pulled per transcript request (Herdr's `--lines` is a byte slice). */
export const MAX_TRANSCRIPT_BYTES = 256 * 1024
const DEFAULT_TRANSCRIPT_BYTES = 96 * 1024

/** Pane ids look like `wA5:p1`; strict so a session id can never become a CLI option. */
const PANE_ID_RE = /^[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{1,64}$/
export const isPaneId = (v: unknown): v is string => typeof v === 'string' && PANE_ID_RE.test(v)

export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'
export type HerdrAgentRecord = {
  agent?: string
  agent_status?: string
  pane_id?: string
  tab_id?: string
  workspace_id?: string
  terminal_id?: string
  cwd?: string
  name?: string
  display_agent?: string
  terminal_title?: string
  terminal_title_stripped?: string
  focused?: boolean
  interactive_ready?: boolean
  revision?: number
  state_change_seq?: number
  completion_seq?: number
  [k: string]: unknown
}

/** Attention buckets, in the order the Inbox triage surface shows them. */
export type MiraSessionAttention = 'needs_you' | 'working' | 'settled'

export type MiraHerdrSession = {
  schema: 'lares.mira_session.v1'
  /** Stable public id: the Herdr pane id (strictly validated, URL-safe). */
  id: string
  terminal_id?: string
  agent?: string
  display_agent: string
  title: string
  workspace_label?: string
  cwd_label?: string
  status: HerdrAgentStatus
  attention: MiraSessionAttention
  focused: boolean
  interactive_ready: boolean
  revision: number
  state_change_seq: number
  completion_seq?: number
  named: boolean
}

export type HerdrDiscovery = {
  schema: 'lares.herdr_sessions.v1'
  available: boolean
  /** Set when Herdr is not installed / not running; the list is then honestly empty. */
  reason?: 'not_installed' | 'unavailable' | 'invalid_output'
  machine_ref: 'local'
  generated_at: string
  counts: { needs_you: number; working: number; settled: number; total: number }
  /** Attention-sorted: Needs you -> Working -> Settled; newest state change first inside a bucket. */
  sessions: MiraHerdrSession[]
}

export type MiraTranscript = {
  schema: 'lares.mira_transcript.v1'
  session_id: string
  attention: MiraSessionAttention
  steps: TranscriptStep[]
  /** Steps folded into readable groups so the Alma-Herdr timeline stays compact. */
  folded: Array<{ kind: TranscriptStep['kind']; label: string; count: number; step_ids: string[] }>
  prompt_cards: InteractiveCliPrompt[]
  active_prompt?: InteractiveCliPrompt
  awaiting_input: boolean
  raw_truncated: boolean
  raw_bytes: number
}

export type MiraReplyRequest = { choice?: number | 'esc' | 'escape'; text?: string }
export type MiraReplyResult = {
  schema: 'lares.mira_reply.v1'
  session_id: string
  ok: boolean
  mode: 'choice' | 'text'
  /** The literal key(s) or prompt submitted, for the audit trail. */
  sent: string
  herdr_code?: string
}

/** Default runner: real `herdr` process, bounded by a timeout, never throws. */
export const defaultHerdrRunner: HerdrRunner = (args) => new Promise((resolve) => {
  let settled = false
  const done = (r: HerdrRunResult) => { if (!settled) { settled = true; resolve(r) } }
  let child: ReturnType<typeof spawn>
  try { child = spawn(HERDR_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HERDR_NO_COLOR: '1' } }) } catch (e) { return done({ ok: false, code: -1, stdout: '', stderr: (e as Error).message }) }
  let stdout = '', stderr = ''
  child.stdout?.on('data', (d: Buffer) => { if (stdout.length < (8 << 20)) stdout += d.toString('utf8') })
  child.stderr?.on('data', (d: Buffer) => { if (stderr.length < (1 << 20)) stderr += d.toString('utf8') })
  const timer = setTimeout(() => { child.kill('SIGKILL'); done({ ok: false, code: -1, stdout, stderr: stderr || 'herdr timed out' }) }, HERDR_TIMEOUT_MS)
  child.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); done({ ok: false, code: -1, stdout, stderr: e.code === 'ENOENT' ? 'herdr not installed' : e.message }) })
  child.on('close', (code) => { clearTimeout(timer); done({ ok: code === 0, code: code ?? -1, stdout, stderr }) })
})

/** Re-decodes text whose head/tail may have been split inside a multi-byte UTF-8 sequence. */
export const resanitizeUtf8 = (s: string): string => {
  const buf = Buffer.from(s, 'utf8')
  // Drop up to 3 leading and 3 trailing continuation bytes / incomplete lead bytes.
  let start = 0, end = buf.length
  while (start < end && start < 3 && (buf[start]! & 0xc0) === 0x80) start++
  while (end > start && end > buf.length - 3 && (buf[end - 1]! & 0xc0) === 0x80) end--
  if (start > 0 || end < buf.length) {
    // A dangling lead byte at the very end encodes nothing on its own.
    while (end > start && (buf[end - 1]! & 0xe0) === 0xc0 && end === buf.length) end--
    while (start < end && (buf[start]! & 0xe0) === 0xc0 && start === 0) start++
  }
  return buf.subarray(start, end).toString('utf8').replace(/\uFFFD+$/g, '')
}

export type HerdrEnvelope = { id?: string; type?: string; result?: unknown; error?: { code?: string; message?: string } }

/** Parses a Herdr JSON envelope; herdr prints errors as JSON with exit 0, so both are returned. */
export function parseEnvelope(stdout: string): { envelope?: HerdrEnvelope; error?: { code: string; message: string } } {
  const text = stdout.trim()
  if (!text) return {}
  // Tolerate leading log noise by taking the last JSON object line.
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i]!) as unknown
      if (v && typeof v === 'object') {
        const env = v as HerdrEnvelope
        if (env.error && typeof env.error === 'object') return { envelope: env, error: { code: String(env.error.code ?? 'unknown'), message: String(env.error.message ?? env.error.code ?? 'herdr error') } }
        return { envelope: env }
      }
    } catch { /* keep looking */ }
  }
  return {}
}

const label = (p: string | undefined): string | undefined => { if (!p) return undefined; const b = p.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop(); return b || undefined }

/** `blocked` -> needs_you, `working` -> working, everything else is settled (not actionable). */
export function attentionOf(status: HerdrAgentStatus): MiraSessionAttention {
  if (status === 'blocked') return 'needs_you'
  if (status === 'working') return 'working'
  return 'settled'
}
const ATTENTION_RANK: Record<MiraSessionAttention, number> = { needs_you: 0, working: 1, settled: 2 }

function toStatus(raw: unknown): HerdrAgentStatus {
  return raw === 'idle' || raw === 'working' || raw === 'blocked' || raw === 'done' ? raw : 'unknown'
}

/** Projects one Herdr agent record into a Mira session; the host path is reduced to its basename. */
export function projectSession(a: HerdrAgentRecord): MiraHerdrSession | undefined {
  const pane = a.pane_id
  if (!isPaneId(pane)) return undefined
  const status = toStatus(a.agent_status)
  const title = (a.name && a.name.trim()) || (a.terminal_title_stripped && a.terminal_title_stripped.trim()) || a.display_agent || a.agent || pane
  return {
    schema: 'lares.mira_session.v1',
    id: pane,
    ...(typeof a.terminal_id === 'string' ? { terminal_id: a.terminal_id } : {}),
    ...(typeof a.agent === 'string' ? { agent: a.agent } : {}),
    display_agent: a.display_agent || a.agent || 'agent',
    title: title.slice(0, 200),
    ...(label(a.workspace_id) && a.workspace_id ? { workspace_label: a.workspace_id } : {}),
    ...(label(a.cwd) ? { cwd_label: label(a.cwd) } : {}),
    status,
    attention: attentionOf(status),
    focused: a.focused === true,
    interactive_ready: a.interactive_ready === true,
    revision: Number(a.revision) || 0,
    state_change_seq: Number(a.state_change_seq) || 0,
    ...(typeof a.completion_seq === 'number' ? { completion_seq: a.completion_seq } : {}),
    named: Boolean(a.name && String(a.name).trim()),
  }
}

/** Sorts by attention bucket, then by the most recent state change, then by pane id for stability. */
export function sortSessions(list: MiraHerdrSession[]): MiraHerdrSession[] {
  return [...list].sort((x, y) => ATTENTION_RANK[x.attention] - ATTENTION_RANK[y.attention]
    || Number(y.focused) - Number(x.focused)
    || y.state_change_seq - x.state_change_seq
    || y.revision - x.revision
    || x.id.localeCompare(y.id))
}

/**
 * `herdr agent list` -> attention-sorted sessions. Never throws: an absent or broken Herdr
 * yields `available: false` with an empty list and a machine-readable reason.
 */
export async function discoverSessions(runner: HerdrRunner = defaultHerdrRunner, opts: { now?: () => Date } = {}): Promise<HerdrDiscovery> {
  const base = { schema: 'lares.herdr_sessions.v1' as const, machine_ref: 'local' as const, generated_at: (opts.now ?? (() => new Date()))().toISOString() }
  let r: HerdrRunResult
  try { r = await runner(['agent', 'list']) } catch (e) { r = { ok: false, code: -1, stdout: '', stderr: (e as Error).message } }
  if (!r.ok) {
    const notInstalled = r.code === -1 && /ENOENT|not installed|spawn .*ENOENT/i.test(r.stderr)
    return { ...base, available: false, reason: notInstalled ? 'not_installed' : 'unavailable', counts: { needs_you: 0, working: 0, settled: 0, total: 0 }, sessions: [] }
  }
  const { envelope, error } = parseEnvelope(r.stdout)
  if (error) return { ...base, available: false, reason: 'unavailable', counts: { needs_you: 0, working: 0, settled: 0, total: 0 }, sessions: [] }
  const agents = (envelope?.result as { agents?: unknown } | undefined)?.agents
  if (!Array.isArray(agents)) return { ...base, available: false, reason: 'invalid_output', counts: { needs_you: 0, working: 0, settled: 0, total: 0 }, sessions: [] }
  const sessions = sortSessions(agents.map((a) => projectSession((a ?? {}) as HerdrAgentRecord)).filter((s): s is MiraHerdrSession => Boolean(s)))
  const counts = { needs_you: 0, working: 0, settled: 0, total: sessions.length }
  for (const s of sessions) counts[s.attention]++
  return { ...base, available: true, counts, sessions }
}

/** Folds consecutive same-kind steps so the timeline stays readable without dropping anything. */
export function foldSteps(steps: TranscriptStep[]): MiraTranscript['folded'] {
  const out: MiraTranscript['folded'] = []
  for (const s of steps) {
    const last = out.at(-1)
    if (last && last.kind === s.kind && last.label === s.label) { last.count++; last.step_ids.push(s.id); continue }
    out.push({ kind: s.kind, label: s.label, count: 1, step_ids: [s.id] })
  }
  return out
}

/** Every detected prompt becomes a card; the open one (last in the buffer) is `active`. */
export function toTranscript(sessionId: string, attention: MiraSessionAttention, t: HerdrTranscript, rawBytes: number): MiraTranscript {
  const steps = t.steps
  const prompt_cards = steps.filter((s) => s.kind === 'cli_prompt' && s.prompt).map((s) => s.prompt!)
  // Deduplicate identical consecutive prompt ids (the same open prompt re-rendered).
  const uniq: InteractiveCliPrompt[] = []
  for (const p of prompt_cards) if (!uniq.some((q) => q.prompt_id === p.prompt_id)) uniq.push(p)
  const active = t.awaiting_input && t.active_prompt ? t.active_prompt : undefined
  return {
    schema: 'lares.mira_transcript.v1',
    session_id: sessionId,
    attention,
    steps,
    folded: foldSteps(steps),
    prompt_cards: uniq,
    ...(active ? { active_prompt: active } : {}),
    awaiting_input: Boolean(active),
    raw_truncated: Boolean((t as { raw_truncated?: boolean }).raw_truncated),
    raw_bytes: rawBytes,
  }
}

/**
 * Reads recent terminal output and parses it into folded steps + 1-Tap prompt cards.
 * A pane Herdr no longer knows about is surfaced as `not_found` rather than an empty transcript.
 */
export async function readTranscript(runner: HerdrRunner, sessionId: string, attention: MiraSessionAttention, opts: { bytes?: number } = {}): Promise<MiraTranscript> {
  if (!isPaneId(sessionId)) throw new HerdrAdapterError('invalid_argument', 'invalid session id')
  const bytes = Math.min(Math.max(Math.trunc(opts.bytes ?? DEFAULT_TRANSCRIPT_BYTES), 1024), MAX_TRANSCRIPT_BYTES)
  const r = await runner(['agent', 'read', sessionId, '--source', 'recent', '--lines', String(bytes), '--format', 'ansi'])
  // `agent read` prints text, but a missing target still comes back as a JSON error envelope.
  const parsedRead = parseEnvelope(r.stdout.length < 4096 ? r.stdout : '')
  const readCode: string | undefined = parsedRead.error?.code
  const readMessage: string | undefined = parsedRead.error?.message
  if (!r.ok || readCode === 'agent_not_found') throw new HerdrAdapterError(readCode === 'agent_not_found' ? 'not_found' : 'internal', readMessage ?? (r.stderr || 'herdr agent read failed'))
  const raw = resanitizeUtf8(r.stdout)
  return toTranscript(sessionId, attention, parseHerdrTranscript(raw, sessionId), Buffer.byteLength(raw, 'utf8'))
}

const CHOICE_KEY: Record<number, string> = { 1: '1', 2: '2', 3: '3' }

/**
 * Sends a 1-Tap choice (numbered option or Esc) or a free-text reply to an agent.
 * `requireOpenPrompt` guards choices so a stray keystroke never lands in a working agent.
 */
export async function replyToSession(runner: HerdrRunner, sessionId: string, req: MiraReplyRequest, guard: { awaiting_input: boolean; blocked: boolean }): Promise<MiraReplyResult> {
  if (!isPaneId(sessionId)) throw new HerdrAdapterError('invalid_argument', 'invalid session id')
  const hasChoice = req.choice !== undefined
  const hasText = typeof req.text === 'string' && req.text.trim() !== ''
  if (hasChoice && hasText) throw new HerdrAdapterError('invalid_argument', 'send either a choice or text, not both')
  if (!hasChoice && !hasText) throw new HerdrAdapterError('invalid_argument', 'choice or text is required')

  if (hasChoice) {
    const key = req.choice === 'esc' || req.choice === 'escape' ? 'esc' : CHOICE_KEY[Number(req.choice)]
    if (!key) throw new HerdrAdapterError('invalid_argument', 'choice must be 1, 2, 3 or esc')
    if (!guard.awaiting_input && !guard.blocked) throw new HerdrAdapterError('prompt_not_open', 'this agent is not waiting on a choice; open prompts accept 1-tap replies')
    const r = await runner(['agent', 'send-keys', sessionId, key])
    const { error: sendErr } = parseEnvelope(r.stdout.length < 4096 ? r.stdout : '')
    if (!r.ok || sendErr) throw new HerdrAdapterError(sendErr?.code === 'agent_not_found' ? 'not_found' : 'send_failed', sendErr?.message ?? (r.stderr || 'herdr agent send-keys failed'), sendErr?.code)
    return { schema: 'lares.mira_reply.v1', session_id: sessionId, ok: true, mode: 'choice', sent: key }
  }

  const text = req.text!.trim()
  if (text.length > 8000 || text.includes('\0')) throw new HerdrAdapterError('invalid_argument', 'text is too long or contains a null byte')
  // Herdr refuses `prompt` while blocked (agent_blocked); a blocked agent needs a choice instead.
  if (guard.blocked) throw new HerdrAdapterError('agent_blocked', 'this agent is blocked on a choice; send a 1-tap choice instead of text')
  const r = await runner(['agent', 'prompt', sessionId, text])
  const { error: promptErr } = parseEnvelope(r.stdout.length < 4096 ? r.stdout : '')
  if (!r.ok || promptErr) throw new HerdrAdapterError(promptErr?.code === 'agent_blocked' ? 'agent_blocked' : promptErr?.code === 'agent_not_found' ? 'not_found' : 'send_failed', promptErr?.message ?? (r.stderr || 'herdr agent prompt failed'), promptErr?.code)
  return { schema: 'lares.mira_reply.v1', session_id: sessionId, ok: true, mode: 'text', sent: text.slice(0, 200) }
}

export type HerdrAdapterErrorCode = 'invalid_argument' | 'not_found' | 'prompt_not_open' | 'agent_blocked' | 'send_failed' | 'internal'
export class HerdrAdapterError extends Error {
  constructor(public readonly code: HerdrAdapterErrorCode, message: string, public readonly herdr_code?: string) { super(message); this.name = 'HerdrAdapterError' }
}
