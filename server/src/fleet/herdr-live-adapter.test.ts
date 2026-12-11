import { describe, expect, test } from 'bun:test'
import {
  HERDR_BIN,
  HerdrAdapterError,
  attentionOf,
  defaultHerdrRunner,
  discoverSessions,
  foldSteps,
  isPaneId,
  parseEnvelope,
  projectSession,
  readTranscript,
  replyToSession,
  resanitizeUtf8,
  sortSessions,
  toTranscript,
  type HerdrRunResult,
  type HerdrRunner,
  type MiraHerdrSession,
} from './herdr-live-adapter.js'
import { InteractiveCliPromptSchema } from '../../../packages/contracts/src/mira-orchestration.js'

/** A realistic `herdr agent list` payload (shape verified against herdr 0.9.5). */
const agent = (o: Record<string, unknown>) => ({ agent: 'agy', agent_status: 'idle', focused: false, revision: 2, state_change_seq: 10, tab_id: 'w1:t1', workspace_id: 'w1', cwd: '/Users/x/proj', display_agent: 'agy · agy --conversation abc', terminal_id: 'term_1', terminal_title: 'agy --conversation abc', terminal_title_stripped: 'agy --conversation abc', ...o })

const LIST = { id: 'cli:agent:list', type: 'agent_list', result: { agents: [
  agent({ pane_id: 'w1:p1', agent_status: 'idle', state_change_seq: 5 }),
  agent({ pane_id: 'w1:p2', agent_status: 'working', state_change_seq: 9, revision: 3 }),
  agent({ pane_id: 'w1:p3', agent_status: 'blocked', state_change_seq: 2 }),
  agent({ pane_id: 'wH:pP', agent: 'pi', agent_status: 'done', state_change_seq: 40, completion_seq: 12, name: 'mira-be', cwd: '/private/tmp/lares', interactive_ready: true, focused: true }),
  agent({ pane_id: 'bad pane', agent_status: 'working' }), // malformed pane id is dropped, never crashes the list
  { agent_status: 'unknown' }, // no pane at all
] } }

type Script = (args: string[]) => HerdrRunResult | Promise<HerdrRunResult>
const runner = (script: Script): HerdrRunner & { calls: string[][] } => {
  const calls: string[][] = []
  const fn = async (args: string[]) => { calls.push(args); return script(args) }
  return Object.assign(fn, { calls })
}
const ok = (stdout: string): HerdrRunResult => ({ ok: true, code: 0, stdout, stderr: '' })
const json = (v: unknown) => ok(JSON.stringify(v))

const PROMPT_RAW = [
  '● Bash(git status --porcelain) (exit 0)',
  '● Read(src/app.ts)',
  '❯ Do you want to run the following Bash command?',
  '  Bash command: bun test server/src',
  '❯ 1. Yes',
  '  2. Yes, and do not ask again for bun commands in /Users/x/proj',
  '  3. No, and tell Claude what to do differently (esc)',
].join('\r\n') + '\r\n'

describe('herdr live adapter: discovery', () => {
  test('isPaneId accepts strict Herdr pane ids and rejects anything that could become a CLI option', () => {
    for (const id of ['wA5:p1', 'w1:t1', 'wH:pP', 'a-b_c:d-e_f']) expect(isPaneId(id)).toBe(true)
    for (const id of ['--machine=x', 'w1', 'w1:p1:x', 'w1:p1 extra', 'w1:p1\n', '', 'w1:p1/../etc', 'w1:p1;', 'w1:$']) expect(isPaneId(id)).toBe(false)
    expect(isPaneId(undefined)).toBe(false)
    expect(isPaneId(42)).toBe(false)
  })

  test('parseEnvelope reads results and herdr JSON errors (which arrive with exit 0)', () => {
    expect(parseEnvelope(JSON.stringify(LIST)).envelope?.type).toBe('agent_list')
    const err = parseEnvelope('{"error":{"code":"agent_not_found","message":"agent target nope:p9 not found"},"id":"cli:agent:get"}')
    expect(err.error).toEqual({ code: 'agent_not_found', message: 'agent target nope:p9 not found' })
    expect(parseEnvelope('')).toEqual({})
    expect(parseEnvelope('not json')).toEqual({})
    // leading log noise before the envelope is tolerated (last JSON line wins)
    expect(parseEnvelope('warn: something\n' + JSON.stringify({ id: 'x', result: { ok: true } })).envelope?.result).toEqual({ ok: true })
  })

  test('discoverSessions parses the real envelope, drops malformed panes, and sorts Needs you -> Working -> Settled', async () => {
    const r = runner(() => json(LIST))
    const d = await discoverSessions(r, { now: () => new Date('2026-12-11T10:00:00.000Z') })
    expect(r.calls).toEqual([['agent', 'list']])
    expect(d.available).toBe(true)
    expect(d.reason).toBeUndefined()
    expect(d.machine_ref).toBe('local')
    expect(d.generated_at).toBe('2026-12-11T10:00:00.000Z')
    expect(d.counts).toEqual({ needs_you: 1, working: 1, settled: 2, total: 4 })
    expect(d.sessions.map((s) => s.id)).toEqual(['w1:p3', 'w1:p2', 'wH:pP', 'w1:p1'])
    expect(d.sessions.map((s) => s.attention)).toEqual(['needs_you', 'working', 'settled', 'settled'])
    for (const s of d.sessions) expect(s.schema).toBe('lares.mira_session.v1')
    // host paths are reduced to a basename label, never leaked
    expect(JSON.stringify(d)).not.toContain('/Users/x/proj')
    expect(JSON.stringify(d)).not.toContain('/private/tmp/lares')
    const named = d.sessions.find((s) => s.id === 'wH:pP')!
    expect(named).toMatchObject({ title: 'mira-be', cwd_label: 'lares', agent: 'pi', status: 'done', completion_seq: 12, named: true, focused: true, interactive_ready: true })
    const untitled = d.sessions.find((s) => s.id === 'w1:p1')!
    expect(untitled).toMatchObject({ title: 'agy --conversation abc', named: false, cwd_label: 'proj', workspace_label: 'w1', terminal_id: 'term_1' })
  })

  test('discoverSessions returns an honest empty list when herdr is absent, broken, or emits garbage', async () => {
    const enoent = runner(() => ({ ok: false, code: -1, stdout: '', stderr: 'spawn herdr ENOENT' }))
    expect(await discoverSessions(enoent)).toMatchObject({ available: false, reason: 'not_installed', sessions: [], counts: { needs_you: 0, working: 0, settled: 0, total: 0 } })
    expect(await discoverSessions(runner(() => ({ ok: false, code: -1, stdout: '', stderr: 'herdr not installed' })))).toMatchObject({ available: false, reason: 'not_installed' })
    expect(await discoverSessions(runner(() => ({ ok: false, code: 7, stdout: '', stderr: 'server not running' })))).toMatchObject({ available: false, reason: 'unavailable', sessions: [] })
    expect(await discoverSessions(runner(() => json({ error: { code: 'server_unreachable', message: 'nope' } })))).toMatchObject({ available: false, reason: 'unavailable' })
    expect(await discoverSessions(runner(() => ok('')))).toMatchObject({ available: false, reason: 'invalid_output' })
    expect(await discoverSessions(runner(() => ok('garbage')))).toMatchObject({ available: false, reason: 'invalid_output' })
    expect(await discoverSessions(runner(() => json({ id: 'x', result: { agents: 'nope' } })))).toMatchObject({ available: false, reason: 'invalid_output' })
    // a runner that throws is contained, never propagated
    const throwing: HerdrRunner = async () => { throw new Error('boom') }
    expect(await discoverSessions(throwing)).toMatchObject({ available: false, reason: 'unavailable', sessions: [] })
    // an empty agent list is available + empty (not an error)
    const empty = await discoverSessions(runner(() => json({ result: { agents: [] } })))
    expect(empty).toMatchObject({ available: true, sessions: [], counts: { needs_you: 0, working: 0, settled: 0, total: 0 } })
  })

  test('attentionOf and sortSessions implement the Inbox ordering deterministically', () => {
    expect(attentionOf('blocked')).toBe('needs_you')
    expect(attentionOf('working')).toBe('working')
    for (const s of ['idle', 'done', 'unknown'] as const) expect(attentionOf(s)).toBe('settled')
    const mk = (id: string, attention: MiraHerdrSession['attention'], seq: number, focused = false): MiraHerdrSession => ({ schema: 'lares.mira_session.v1', id, display_agent: 'a', title: id, status: attention === 'needs_you' ? 'blocked' : attention === 'working' ? 'working' : 'idle', attention, focused, interactive_ready: false, revision: 1, state_change_seq: seq, named: false })
    const sorted = sortSessions([mk('w1:p9', 'settled', 99), mk('w1:p8', 'working', 1), mk('w1:p7', 'needs_you', 1), mk('w1:p6', 'working', 5, true), mk('w1:p5', 'needs_you', 3)])
    expect(sorted.map((s) => s.id)).toEqual(['w1:p5', 'w1:p7', 'w1:p6', 'w1:p8', 'w1:p9'])
    // input is never mutated
    const orig = [mk('a:b', 'settled', 1), mk('c:d', 'needs_you', 1)]
    sortSessions(orig)
    expect(orig.map((s) => s.id)).toEqual(['a:b', 'c:d'])
  })

  test('projectSession falls back through title sources and never emits the host path', () => {
    expect(projectSession({ pane_id: 'w1:p1' })?.title).toBe('w1:p1')
    expect(projectSession({ pane_id: 'w1:p1', display_agent: 'agy · x' })?.title).toBe('agy · x')
    expect(projectSession({ pane_id: 'w1:p1', display_agent: 'agy · x', terminal_title_stripped: '  Clean title  ' })?.title).toBe('Clean title')
    expect(projectSession({ pane_id: 'w1:p1', display_agent: 'agy · x', name: ' my-lane ' })?.title).toBe('my-lane')
    expect(projectSession({ pane_id: 'w1:p1', agent_status: 'weird' })?.status).toBe('unknown')
    expect(projectSession({ pane_id: 'w1:p1', cwd: '/' })?.cwd_label).toBeUndefined()
    expect(projectSession({ pane_id: 'nope' })).toBeUndefined()
    expect(projectSession({ pane_id: 'w1:p1', terminal_title_stripped: 'x'.repeat(500) })!.title).toHaveLength(200)
  })
})

describe('herdr live adapter: transcript', () => {
  test('resanitizeUtf8 repairs the multi-byte glyph that --lines byte slicing leaves behind', () => {
    const whole = '  ● Swarm(MuWeave)  Done · 231 posts\n'
    const buf = Buffer.from(whole, 'utf8')
    // split inside the 3-byte '●' at both ends, exactly like a byte-bounded --lines read
    const cut = Buffer.concat([buf.subarray(1), buf.subarray(0, 1)]).toString('utf8')
    const fixed = resanitizeUtf8(cut)
    expect(fixed).not.toContain('\uFFFD')
    expect(fixed).toContain('Swarm(MuWeave)')
    expect(resanitizeUtf8('plain ascii\r\n')).toBe('plain ascii\r\n')
    expect(resanitizeUtf8('')).toBe('')
    expect(resanitizeUtf8('中文ok')).toBe('中文ok')
  })

  test('readTranscript runs `agent read` with bounded --lines and parses folded steps + 1-tap cards', async () => {
    const r = runner(() => ok(PROMPT_RAW))
    const t = await readTranscript(r, 'wH:pP', 'needs_you', { bytes: 4096 })
    expect(r.calls).toEqual([['agent', 'read', 'wH:pP', '--source', 'recent', '--lines', '4096', '--format', 'ansi']])
    expect(t.schema).toBe('lares.mira_transcript.v1')
    expect(t.session_id).toBe('wH:pP')
    expect(t.attention).toBe('needs_you')
    expect(t.awaiting_input).toBe(true)
    expect(t.active_prompt).toBeDefined()
    expect(t.prompt_cards).toHaveLength(1)
    expect(() => InteractiveCliPromptSchema.parse(t.active_prompt)).not.toThrow()
    expect(t.active_prompt).toMatchObject({ pane_ref: 'wH:pP', kind: 'Bash command', command: 'Bash command: bun test server/src', options: ['Yes', 'Yes, and do not ask again for bun commands in /Users/x/proj', 'No, and tell Claude what to do differently (esc)'], default_index: 0 })
    expect(t.active_prompt!.title).toContain('Do you want to run the following Bash command?')
    expect(t.steps.map((s) => s.kind)).toEqual(['command', 'read_files', 'cli_prompt'])
    expect(t.steps[0]).toMatchObject({ label: 'git status --porcelain', command: 'git status --porcelain', exit_code: 0 })
    expect(t.steps[1]).toMatchObject({ kind: 'read_files', files: ['src/app.ts'] })
    // folding groups the two consecutive tool lines only when kind+label match; here they differ
    expect(t.folded.map((f) => f.kind)).toEqual(['command', 'read_files', 'cli_prompt'])
    expect(t.folded.every((f) => f.count === 1 && f.step_ids.length === 1)).toBe(true)
    expect(t.raw_truncated).toBe(false)
    expect(t.raw_bytes).toBe(Buffer.byteLength(PROMPT_RAW, 'utf8'))
    // --lines is clamped to a sane range
    await readTranscript(runner(() => ok('x')), 'w1:p1', 'settled', { bytes: 1 })
    await readTranscript(runner(() => ok('x')), 'w1:p1', 'settled', { bytes: 99_999_999 })
  })

  test('foldSteps collapses consecutive identical steps without losing ids', async () => {
    const raw = ['● Read(a.ts)', '● Read(a.ts)', '● Read(a.ts)', '● Edit(b.ts)', '● Read(a.ts)', 'some prose', 'more prose'].join('\n')
    const t = await readTranscript(runner(() => ok(raw)), 'w1:p1', 'working')
    expect(t.folded).toHaveLength(5) // Read a.ts x3 folded, Edit, Read again (not adjacent), 2 distinct messages
    expect(t.folded[0]).toMatchObject({ kind: 'read_files', label: 'Read 1 file', count: 3 })
    expect(t.folded[0]!.step_ids).toEqual(t.steps.slice(0, 3).map((s) => s.id))
    expect(t.awaiting_input).toBe(false)
    expect(t.active_prompt).toBeUndefined()
    expect(t.prompt_cards).toEqual([])
  })

  test('a prompt followed by more output is no longer awaiting input; repeated renders dedupe to one card', async () => {
    const raw = PROMPT_RAW + '❯ 1\r\n● Bash(bun test) (exit 0)\r\nworking on it\r\n'
    const t = await readTranscript(runner(() => ok(raw)), 'wH:pP', 'working')
    expect(t.awaiting_input).toBe(false)
    expect(t.active_prompt).toBeUndefined()
    expect(t.prompt_cards.length).toBeGreaterThanOrEqual(1) // the historical card is kept for the timeline
    expect(t.steps.at(-1)!.kind).toBe('message')
  })

  test('readTranscript surfaces unknown panes as not_found and CLI failures as internal', async () => {
    const nf = runner(() => json({ error: { code: 'agent_not_found', message: 'agent target w9:p9 not found' } }))
    try { await readTranscript(nf, 'w9:p9', 'settled'); throw new Error('should throw') } catch (e) { expect(e).toBeInstanceOf(HerdrAdapterError); expect((e as HerdrAdapterError).code).toBe('not_found'); expect((e as Error).message).toContain('w9:p9') }
    const broken = runner(() => ({ ok: false, code: 1, stdout: '', stderr: 'socket closed' }))
    try { await readTranscript(broken, 'w1:p1', 'settled'); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('internal') }
    const bad = runner(() => ok('x'))
    try { await readTranscript(bad, '--machine=evil', 'settled'); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
    expect(bad.calls).toEqual([])
    // a long transcript body is never mistaken for an error envelope
    const long = await readTranscript(runner(() => ok('line\n'.repeat(2000))), 'w1:p1', 'settled')
    expect(long.steps.length).toBeGreaterThan(0)
  })

  test('toTranscript reports truncation from the parser honestly', () => {
    const big = 'x'.repeat(50) + '\n'
    const raw = big.repeat(Math.ceil((1 << 20) / big.length) + 10)
    const t = toTranscript('w1:p1', 'settled', { schema: 'lares.herdr_transcript.v1', pane_ref: 'w1:p1', steps: [], raw, unparsed_spans: [], awaiting_input: false, raw_truncated: true } as never, 5)
    expect(t.raw_truncated).toBe(true)
    expect(t.raw_bytes).toBe(5)
  })
})

describe('herdr live adapter: reply', () => {
  test('a 1-tap choice sends exactly one key via send-keys, only while a prompt is open', async () => {
    const r = runner(() => ok(''))
    const res = await replyToSession(r, 'wH:pP', { choice: 2 }, { awaiting_input: true, blocked: true })
    expect(r.calls).toEqual([['agent', 'send-keys', 'wH:pP', '2']])
    expect(res).toEqual({ schema: 'lares.mira_reply.v1', session_id: 'wH:pP', ok: true, mode: 'choice', sent: '2' })
    expect(await replyToSession(runner(() => ok('')), 'wH:pP', { choice: 'esc' }, { awaiting_input: true, blocked: false })).toMatchObject({ mode: 'choice', sent: 'esc' })
    expect(await replyToSession(runner(() => ok('')), 'wH:pP', { choice: 'escape' }, { awaiting_input: true, blocked: false })).toMatchObject({ sent: 'esc' })
    expect(await replyToSession(runner(() => ok('')), 'wH:pP', { choice: 1 }, { awaiting_input: false, blocked: true })).toMatchObject({ sent: '1' }) // blocked alone is enough
    for (const bad of [0, 4, 9, -1, NaN]) {
      try { await replyToSession(runner(() => ok('')), 'wH:pP', { choice: bad as never }, { awaiting_input: true, blocked: true }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
    }
    // never send a stray keystroke into an agent that is simply working
    const guard = runner(() => ok(''))
    try { await replyToSession(guard, 'w1:p2', { choice: 1 }, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('prompt_not_open') }
    expect(guard.calls).toEqual([])
  })

  test('text replies go through `agent prompt`; a blocked agent is refused locally with agent_blocked', async () => {
    const r = runner(() => ok('{"id":"cli:agent:prompt","result":{"accepted":true}}'))
    const res = await replyToSession(r, 'w1:p2', { text: '  please continue  ' }, { awaiting_input: false, blocked: false })
    expect(r.calls).toEqual([['agent', 'prompt', 'w1:p2', 'please continue']])
    expect(res).toEqual({ schema: 'lares.mira_reply.v1', session_id: 'w1:p2', ok: true, mode: 'text', sent: 'please continue' })
    const blocked = runner(() => ok(''))
    try { await replyToSession(blocked, 'w1:p3', { text: 'hi' }, { awaiting_input: false, blocked: true }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('agent_blocked') }
    expect(blocked.calls).toEqual([])
    for (const text of ['', '   ', 'a'.repeat(8001), 'a\0b']) {
      try { await replyToSession(runner(() => ok('')), 'w1:p2', { text }, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
    }
    try { await replyToSession(runner(() => ok('')), 'w1:p2', {}, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
    try { await replyToSession(runner(() => ok('')), 'w1:p2', { choice: 1, text: 'x' }, { awaiting_input: true, blocked: true }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
  })

  test('herdr error envelopes become typed adapter errors (not_found / agent_blocked / send_failed)', async () => {
    const nf = runner(() => json({ error: { code: 'agent_not_found', message: 'gone' } }))
    try { await replyToSession(nf, 'w9:p9', { choice: 1 }, { awaiting_input: true, blocked: true }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('not_found'); expect((e as HerdrAdapterError).herdr_code).toBe('agent_not_found') }
    const ab = runner(() => json({ error: { code: 'agent_blocked', message: 'agent is blocked' } }))
    try { await replyToSession(ab, 'w1:p3', { text: 'hi' }, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('agent_blocked') }
    const sf = runner(() => json({ error: { code: 'pane_gone', message: 'nope' } }))
    try { await replyToSession(sf, 'w1:p2', { choice: 1 }, { awaiting_input: true, blocked: true }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('send_failed') }
    const crash = runner(() => ({ ok: false, code: 1, stdout: '', stderr: 'boom' }))
    try { await replyToSession(crash, 'w1:p2', { text: 'hi' }, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('send_failed') }
    try { await replyToSession(runner(() => ok('')), '--help', { text: 'hi' }, { awaiting_input: false, blocked: false }); throw new Error('should throw') } catch (e) { expect((e as HerdrAdapterError).code).toBe('invalid_argument') }
  })

  test('defaultHerdrRunner spawns the real binary and never throws (ENOENT is a normal result)', async () => {
    expect(HERDR_BIN).toBe('herdr')
    const present = await defaultHerdrRunner(['--version'])
    // herdr may or may not be installed on the test host; both outcomes are well-formed
    expect(typeof present.ok).toBe('boolean')
    expect(typeof present.code).toBe('number')
    expect(present.code === -1 || present.code === 0).toBe(true)
    if (!present.ok) expect(present.stderr.length).toBeGreaterThan(0)
  })
})
