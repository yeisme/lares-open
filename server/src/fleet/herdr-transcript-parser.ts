/**
 * Herdr transcript parser: raw PTY / session output -> clean Alma-Herdr steps.
 *
 * The raw buffer is the source of truth for "Flip to Terminal" and is never mutated;
 * the parser only *projects* it. Every step carries the byte/line span it came from so
 * the UI can highlight the origin in the raw pane. Nothing here executes anything.
 *
 * Recognised steps (contract: TranscriptStepDisclosure + InteractiveCliPrompt):
 *   read_files   – tool reads (Read / grep over files)
 *   edited_files – Edit / Write / MultiEdit / NotebookEdit
 *   command      – Bash / shell invocations with exit status
 *   cli_prompt   – an interactive 1/2/3/Esc choice prompt surfaced as numbered options
 *   message      – assistant prose
 */
import {
  TranscriptStepDisclosureSchema,
  InteractiveCliPromptSchema,
  type TranscriptStepDisclosure,
  type InteractiveCliPrompt,
} from '../../../packages/contracts/src/mira-orchestration.js'

export type TranscriptStepKind = 'read_files' | 'edited_files' | 'command' | 'cli_prompt' | 'message'

export type TranscriptStep = TranscriptStepDisclosure & {
  kind: TranscriptStepKind
  /** Inclusive [start, end) character span in the raw buffer. */
  span: { start: number; end: number }
  files?: string[]
  command?: string
  exit_code?: number | null
  prompt?: InteractiveCliPrompt
}

export type HerdrTranscript = {
  schema: 'lares.herdr_transcript.v1'
  pane_ref: string
  steps: TranscriptStep[]
  /** The untouched raw PTY buffer for Flip-to-Terminal. */
  raw: string
  /** Steps whose meaning could not be determined (kept, never dropped). */
  unparsed_spans: Array<{ start: number; end: number }>
  /** True when an interactive prompt is currently open and needs the owner. */
  awaiting_input: boolean
  active_prompt?: InteractiveCliPrompt
}

export const MAX_RAW_BYTES = 1 << 20

// ANSI CSI / OSC / ESC sequences are stripped for matching but the raw text is preserved.
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>78]|\r/g

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

export type PromptOption = { label: string }

/**
 * Parses an interactive numbered choice prompt from a line range.
 * Accepts `1) Yes`, `1. Yes`, `[1] Yes`, `❯ 1. Yes`, with an optional trailing
 * `Esc` line. Returns undefined when no numbered options are present.
 */
export function parseNumberedPrompt(lines: string[], paneRef: string, baseLine: number): { prompt: InteractiveCliPrompt; title: string } | undefined {
  const options: PromptOption[] = []
  let title = ''
  let fallbackTitle = ''
  let defaultIndex = 0
  let command: string | undefined
  const headerRe = /^(?:❯\s*)?(?:Do you want to|Would you like to|Choose|Select|Proceed|Continue|Allow)\b.*\?$/i
  for (const raw of lines) {
    const line = stripAnsi(raw).trim()
    if (!line) continue
    const opt = /^(?:❯\s*)?(?:\*\s*)?[\[\(]?([1-9])[\]\)\.]?\s*(?:[•\-–]\s*)?(.+?)\s*$/.exec(line)
    if (opt) {
      const label = opt[2].trim()
      if (/^esc(?:ape)?$/i.test(label)) continue
      options.push({ label })
      if (line.startsWith('❯') || line.startsWith('*')) defaultIndex = options.length - 1
      continue
    }
    if (/^esc(?:ape)?\b/i.test(line)) continue
    // A question-style line is the title; other prose is remembered only as a fallback    // so a "Bash command: …" header never shadows the actual question.
    if (headerRe.test(line) || /\?\s*$/.test(line)) { title = title || line.replace(/^❯\s*/, ''); continue }
    if (!fallbackTitle) fallbackTitle = line.slice(0, 120)
  }
  if (!title) title = fallbackTitle
  if (options.length === 0) return undefined
  // `❯ 1. Bash command` style: a line naming the command ("Bash command: …" or a shell
  // verb) becomes `command`; the prompt `kind` follows.
  const cmdLine = lines.map((l) => stripAnsi(l)).find((l) => /^\s*(?:\$\s*)?(?:Bash command\s*[:\-]\s*)?(?:git|npm|pnpm|bun|go|cargo|python|pip|node|bunx|npx|make|docker|curl|rm|ls|cat|echo)\b/.test(l.trim()) || /^\s*Bash command\s*[:\-]/i.test(l))
  if (cmdLine) command = cmdLine.trim().replace(/^\$\s*/, '')
  const prompt = InteractiveCliPromptSchema.parse({
    prompt_id: `prompt_${paneRef}_${baseLine}_${options.length}`,
    pane_ref: paneRef,
    title: title || 'Choose an option',
    kind: command ? 'Bash command' : 'Choice',
    ...(command ? { command } : {}),
    options: options.map((o) => o.label),
    default_index: defaultIndex,
  })
  return { prompt, title }
}

// Herdr prefixes tool lines with a status glyph (● ✻ ✢ ✳ ✶ · │) and optional padding.
const GLYPH = /^(?:[●✻✢✳✶·│◆▪]\s*)+/
const stripGlyph = (s: string) => s.replace(GLYPH, '')
const READ_RE = /^\s*(?:Read|read_file|view|open|grep|Grep|glob|Glob|search_files?)\b[\s(:]+([^\n)]{1,400})/
const EDIT_RE = /^\s*(?:Edit|Write|MultiEdit|NotebookEdit|update|create_file|apply_patch|str_replace_editor)\b[\s(:]+([^\n)]{1,400})/
const CMD_RE = /^\s*(?:Bash|bash|shell|run_command|execute|exec)\b[\s(:]+([\s\S]{0,400}?)(?:\s*\((?:exit(?:\s*code)?(?:\:|\s*)-?\d+|ok|failed|cancelled)\))?\s*$/
const EXIT_RE = /exit(?:\s*code)?[\s:]+(-?\d+)/i

function filesFromArg(arg: string): string[] {
  const m = /(?:file_path|path|filePath|pattern|target_file)\s*[=:]\s*["'`]?([^"'`\s,)]+)/.exec(arg)
  if (m) return [m[1]]
  const quoted = /["'`]([^"'`]+)["'`]/.exec(arg)
  if (quoted) return [quoted[1]]
  const tok = arg.trim().split(/\s+/)[0]
  return tok ? [tok] : []
}

/**
 * Parse a raw PTY buffer into structured steps. `paneRef` identifies the pane;
 * `promptNumbering` opts into parsing `1/2/3/Esc` choice prompts (default on).
 */
export function parseHerdrTranscript(raw: string, paneRef = 'pane', opts: { promptNumbering?: boolean } = {}): HerdrTranscript {
  const promptNumbering = opts.promptNumbering !== false
  let clipped = raw
  let rawTruncated = false
  if (Buffer.byteLength(raw, 'utf8') > MAX_RAW_BYTES) {
    clipped = Buffer.from(raw, 'utf8').subarray(0, MAX_RAW_BYTES).toString('utf8')
    rawTruncated = true
  }
  const steps: TranscriptStep[] = []
  const unparsed: Array<{ start: number; end: number }> = []
  let offset = 0
  const lines = clipped.split('\n')
  let pendingPrompt: string[] = []
  let pendingStart = 0

  const flushPrompt = () => {
    if (!pendingPrompt.length) return
    const parsed = parseNumberedPrompt(pendingPrompt, paneRef, pendingStart)
    const span = { start: pendingStart, end: offset }
    if (parsed) {
      const step: TranscriptStep = {
        id: `step_${paneRef}_${steps.length}`,
        kind: 'cli_prompt',
        label: parsed.title || parsed.prompt.title || 'Choice prompt',
        detail: parsed.prompt.options.map((o, i) => `${i + 1}. ${o}`).join('\n'),
        span,
        prompt: parsed.prompt,
      }
      steps.push(step)
    } else {
      unparsed.push(span)
    }
    pendingPrompt = []
  }

  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li]!
    const lineStart = offset
    const line = stripAnsi(rawLine)
    const toolLine = stripGlyph(line)
    offset += rawLine.length + 1 // account for the removed "\n"
    const trimmed = line.trim()
    if (!trimmed) continue

    // A question line is the title of an upcoming numbered prompt (look ahead), not a
    // standalone message.
    const nextTrimmed = (lines.slice(li + 1).map((l) => stripAnsi(l).trim()).find((t) => t && !/^esc(?:ape)?$/i.test(t) && !/^Bash command\s*[:\-]/i.test(t))) ?? ''
    const numberedNext = /^(?:❯\s*)?(?:\*\s*)?[\[\(]?[1-9][\]\)\.]?\s+\S/.test(nextTrimmed) || /^esc(?:ape)?\b/i.test(nextTrimmed)
    const numbered = /^(?:❯\s*)?[\[\(]?[1-9][\]\)\.]?\s+\S/.test(trimmed) || /^esc(?:ape)?\b/i.test(trimmed)
    // A `Bash command:` header is part of the prompt card (it names what 1-Tap will run), never a
    // standalone message; it may be indented under the question in real Claude Code layouts.
    const bashHeader = /^Bash command\s*[:\-]/i.test(trimmed) && (pendingPrompt.length > 0 || numberedNext)
    if (promptNumbering && (numbered || bashHeader || (/\?\s*$/.test(trimmed) && (pendingPrompt.length > 0 || numberedNext)))) {
      if (!pendingPrompt.length) pendingStart = lineStart
      pendingPrompt.push(line)
      continue
    }
    flushPrompt()

    let m: RegExpExecArray | null
    if ((m = READ_RE.exec(toolLine))) {
      const files = filesFromArg(m[1])
      steps.push({ id: `step_${paneRef}_${steps.length}`, kind: 'read_files', label: files.length ? `Read ${files.length} file${files.length > 1 ? 's' : ''}` : 'Read files', detail: files.join('\n') || m[1].trim(), span: { start: lineStart, end: offset }, files })
      continue
    }
    if ((m = EDIT_RE.exec(toolLine))) {
      const files = filesFromArg(m[1])
      steps.push({ id: `step_${paneRef}_${steps.length}`, kind: 'edited_files', label: files.length ? `Edited ${files.join(', ')}` : 'Edited file', detail: m[1].trim().slice(0, 400), span: { start: lineStart, end: offset }, files })
      continue
    }
    if ((m = CMD_RE.exec(toolLine))) {
      const exit = EXIT_RE.exec(line)
      const code = exit ? Number(exit[1]) : null
      const cmd = m[1].trim().replace(/\s*\(exit.*\)\s*$/i, '').replace(/\s*\)\s*$/, '')
      steps.push({ id: `step_${paneRef}_${steps.length}`, kind: 'command', label: cmd.split(/\s+/).slice(0, 3).join(' ') || 'Command', detail: cmd.slice(0, 400), span: { start: lineStart, end: offset }, command: cmd, exit_code: code })
      continue
    }
    if (/^(?:❯|>|\$)\s*/.test(trimmed) && !/^(?:❯\s*)?[1-9][\]\)\.]/.test(trimmed)) {
      // User input echo — kept as a message step so the transcript reads in order.
      const text = trimmed.replace(/^(?:❯|>| \$)\s*/, '').slice(0, 400)
      if (text) steps.push({ id: `step_${paneRef}_${steps.length}`, kind: 'message', label: 'You', detail: text, span: { start: lineStart, end: offset } })
      continue
    }
    if (/^[•·-]\s+/.test(trimmed) || /^(?:Thinking|Planning|Working)\b/i.test(trimmed) || /^.{0,160}$/.test(trimmed)) {
      steps.push({ id: `step_${paneRef}_${steps.length}`, kind: 'message', label: trimmed.split(/\s+/).slice(0, 6).join(' ').slice(0, 60) || 'Message', detail: trimmed.slice(0, 1200), span: { start: lineStart, end: offset } })
      continue
    }
    unparsed.push({ start: lineStart, end: offset })
  }
  flushPrompt()

  // A prompt only awaits input when it is the LAST thing in the buffer; anything after
  // it (a user reply, more output) means the turn moved on.
  const last = steps.at(-1)
  const awaiting = last?.kind === 'cli_prompt'
  const transcript: HerdrTranscript = {
    schema: 'lares.herdr_transcript.v1',
    pane_ref: paneRef,
    steps,
    raw: clipped,
    unparsed_spans: unparsed,
    awaiting_input: awaiting,
    ...(awaiting && last?.prompt ? { active_prompt: last.prompt } : {}),
  }
  if (rawTruncated) (transcript as { raw_truncated?: boolean }).raw_truncated = true
  // Every step must satisfy the frozen disclosure contract.
  for (const s of transcript.steps) {
    if (!s.label) s.label = s.kind.replace('_', ' ')
    TranscriptStepDisclosureSchema.parse({ id: s.id, label: s.label, detail: s.detail, ...(s.elapsed_ms !== undefined ? { elapsed_ms: s.elapsed_ms } : {}) })
  }
  return transcript
}
