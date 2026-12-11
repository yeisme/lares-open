import { describe, expect, test } from 'bun:test'
import { runBtw, promoteToSubagent, snapshotContext, normalizeBtwQuestion, type BtwContextSnapshot } from './btw-ephemeral.js'
import { BtwEphemeralResponseSchema } from '../../../packages/contracts/src/mira-orchestration.js'
import { SubagentManager, SubagentDepthError, SubagentLimitError, SubagentNotFoundError, SubagentStateError, MAX_SUBAGENT_DEPTH, SUBAGENT_CAPABLE_RUNTIMES } from './subagent-manager.js'
import { launchNativeSwarm, validateSwarmRuntime, transitionMember, NATIVE_SWARM_RUNTIMES, isSwarmRuntime } from './exclusive-swarm-bridge.js'
import { packageHandoff, rewindToFork, redactHandoffSecrets, type CheckpointPort } from './handoff-and-rewind.js'

describe('btw-ephemeral', () => {
  const snap = snapshotContext({ session_id: 's1', transcript: [{ role: 'user', text: 'fix the bug' }, { role: 'assistant', text: 'on it' }], files_touched: ['a.ts', 'a.ts', 'b.ts'], cwd: '/repo', branch: 'main', tokens: { total: 10, max: 100 } })

  test('snapshot is deeply frozen and trimmed', () => {
    expect(Object.isFrozen(snap)).toBe(true)
    expect(Object.isFrozen(snap.transcript)).toBe(true)
    expect(Object.isFrozen(snap.transcript[0])).toBe(true)
    expect(snap.files_touched).toEqual(['a.ts', 'b.ts'])
    expect(() => { (snap as { cwd: string }).cwd = 'x' }).toThrow()
    expect(() => { (snap.transcript as unknown as Array<unknown>).push(1) }).toThrow()
  })

  test('runBtw never mutates main context and satisfies the contract', async () => {
    let seen: BtwContextSnapshot | undefined
    const { response, mutated_main_context } = await runBtw(
      { session_id: 's1', question: 'what does a.ts do?', fast_model: 'fast-1', include_context_snapshot: true },
      snap,
      { answer: (q, s) => { seen = s; return `answer to ${q}` }, now: (() => { let t = 1000; return () => (t += 5) })(), id: () => 'btw_fixed' },
    )
    expect(mutated_main_context).toBe(false)
    expect(response.pollutes_main_context).toBe(false)
    expect(response.btw_id).toBe('btw_fixed')
    expect(response.answer).toBe('answer to what does a.ts do?')
    expect(response.model_used).toBe('fast-1')
    expect(response.latency_ms).toBe(5)
    expect(seen?.files_touched).toEqual(['a.ts', 'b.ts'])
    expect(() => BtwEphemeralResponseSchema.parse(response)).not.toThrow()
    // The answer function cannot mutate the snapshot it was handed.
    expect(Object.isFrozen(seen)).toBe(true)
  })

  test('include_context_snapshot=false strips transcript and files; session mismatch is refused', async () => {
    let seen: BtwContextSnapshot | undefined
    const { response } = await runBtw({ session_id: 's1', question: 'q', include_context_snapshot: false }, snap, { answer: (_q, s) => { seen = s; return 'a' } })
    expect(seen?.transcript).toHaveLength(0)
    expect(seen?.files_touched).toHaveLength(0)
    expect(response.schema).toBe('lares.btw_ephemeral.v1')
    await expect(runBtw({ session_id: 'other', question: 'q' }, snap, { answer: () => 'x' })).rejects.toThrow(/does not match/)
    expect(normalizeBtwQuestion('  hi  ')).toBe('hi')
    expect(() => normalizeBtwQuestion('')).toThrow(/required/)
    expect(() => normalizeBtwQuestion('x'.repeat(4001))).toThrow(/exceeds/)
    expect(() => normalizeBtwQuestion('a\0b')).toThrow(/null/)
  })

  test('promoteToSubagent builds a depth-1 handoff and still does not touch main context', async () => {
    const { response } = await runBtw({ session_id: 's1', question: 'why does b.ts fail?' }, snap, { answer: () => 'because of X' })
    const p = promoteToSubagent(response)
    expect(p).toMatchObject({ ok: true, promoted: true, btw_id: response.btw_id, mutated_main_context: false, handoff: { role: 'btw_promoted', depth: 1, question: 'why does b.ts fail?', answer: 'because of X' } })
    expect(p.handoff.brief).toContain('Verify and expand')
    expect(() => promoteToSubagent({ ...response, pollutes_main_context: true } as never)).toThrow()
  })
})

describe('subagent-manager', () => {
  const mk = () => new SubagentManager({ now: (() => { let t = 0; return () => (t += 1000) })() })

  test('spawns for all 7 runtimes with depth <= 2 and enforces depth', () => {
    const m = mk()
    for (const rt of SUBAGENT_CAPABLE_RUNTIMES) {
      const n = m.spawn({ parent_session_id: 's', runtime: rt, model: 'auto', brief: `b-${rt}` })
      expect(n.runtime).toBe(rt)
      expect(n.depth).toBe(1)
      expect(n.status).toBe('working')
      expect(n.elapsed_ms).toBeGreaterThanOrEqual(0)
    }
    const child = m.spawn({ parent_session_id: 's', depth: 2, runtime: 'codex', model: 'gpt', brief: 'deep', role: 'reviewer' })
    expect(child.depth).toBe(2)
    expect(MAX_SUBAGENT_DEPTH).toBe(2)
    const fresh = new SubagentManager()
    for (const d of [0, 3, 1.5]) expect(() => fresh.spawn({ parent_session_id: 's', depth: d, runtime: 'codex', model: 'x', brief: 'b' })).toThrow(SubagentDepthError)
    try { fresh.spawn({ parent_session_id: 's', depth: 3, runtime: 'codex', model: 'x', brief: 'b' }) } catch (e) { expect((e as SubagentDepthError).code).toBe('SUBAGENT_DEPTH_EXCEEDED') }
    expect(() => fresh.spawn({ parent_session_id: 's', runtime: 'nope', model: 'x', brief: 'b' })).toThrow(/Unknown runtime/)
    expect(() => fresh.spawn({ parent_session_id: 's', runtime: 'codex', model: 'x', brief: '' })).toThrow(/brief/)
    expect(() => fresh.spawn({ parent_session_id: '', runtime: 'codex', model: 'x', brief: 'b' })).toThrow(/parent_session_id/)
    // Input validation wins over capacity errors even on a saturated session.
    const busy = new SubagentManager()
    for (let i = 0; i < 8; i++) busy.spawn({ parent_session_id: 's', runtime: 'kimi', model: 'x', brief: `b${i}` })
    expect(() => busy.spawn({ parent_session_id: 's', runtime: 'kimi', model: 'x', brief: '' })).toThrow(/brief/)
    expect(() => busy.spawn({ parent_session_id: 's', runtime: 'kimi', model: 'x', brief: 'ok' })).toThrow(/concurrency/)
  })

  test('a depth-2 node requires a depth-1 sibling; tree() nests children under the nearest parent', () => {
    const m = mk()
    const fresh = new SubagentManager()
    expect(() => fresh.spawn({ parent_session_id: 's2', depth: 2, runtime: 'pi', model: 'x', brief: 'b' })).toThrow(/requires an existing depth-1/)
    const a = m.spawn({ parent_session_id: 's', runtime: 'codex', model: 'x', brief: 'a' })
    const c1 = m.spawn({ parent_session_id: 's', depth: 2, runtime: 'gemini', model: 'x', brief: 'c1' })
    const b = m.spawn({ parent_session_id: 's', runtime: 'claude_code', model: 'x', brief: 'b' })
    const c2 = m.spawn({ parent_session_id: 's', depth: 2, runtime: 'ollama', model: 'x', brief: 'c2' })
    const tree = m.tree('s')
    expect(tree.map((t) => t.node.id)).toEqual([a.id, b.id])
    expect(tree[0]!.children.map((c) => c.id)).toEqual([c1.id])
    expect(tree[1]!.children.map((c) => c.id)).toEqual([c2.id])
    expect(m.list('s')).toHaveLength(4)
    expect(m.list('s').every((n) => n.depth <= 2)).toBe(true)
  })

  test('steer, complete, needs_you/resume, fail, cancel are state-checked', () => {
    const m = mk()
    const n = m.spawn({ parent_session_id: 's', runtime: 'codex', model: 'x', brief: 'do it' })
    const steered = m.steer(n.id, 'also add tests')
    expect(steered.brief).toContain('[steer 1')
    expect(steered.brief).toContain('also add tests')
    expect(m.message(n.id, 'and docs').brief).toContain('[steer 2')
    expect(() => m.steer(n.id, '')).toThrow(/Steer text/)
    const y = m.needsYou(n.id, 'approve the migration?')
    expect(y.status).toBe('needs_you')
    expect(() => m.needsYou(n.id, 'x')).toThrow(SubagentStateError)
    expect(m.resume(n.id).status).toBe('working')
    const done = m.complete(n.id, { summary: 'done', tokens_used: 123.9, tools_summary: ['Read', 'Bash'], worktree_ref: 'wt1', owner: 'o' })
    expect(done.status).toBe('done')
    expect(done.tokens_used).toBe(123)
    expect(done.tools_summary).toEqual(['Read', 'Bash'])
    expect(done.elapsed_ms).toBeGreaterThan(0)
    expect(() => m.steer(done.id, 'x')).toThrow(/Cannot steer a done/)
    expect(() => m.cancel(done.id)).toThrow(/already done/)
    const f = m.spawn({ parent_session_id: 's', runtime: 'pi', model: 'x', brief: 'f' })
    expect(m.fail(f.id, 'boom').status).toBe('failed')
    const c = m.spawn({ parent_session_id: 's', runtime: 'pi', model: 'x', brief: 'c' })
    expect(m.cancel(c.id, 'owner stopped').status).toBe('failed')
    expect(() => m.resume(c.id)).toThrow(/Only needs_you/)
    expect(() => m.get('nope')).toThrow(SubagentNotFoundError)
    expect(m.list('other-session')).toEqual([])
  })

  test('model-swap rerun closes the old node and spawns a replacement with the same brief', () => {
    const m = mk()
    const n = m.spawn({ parent_session_id: 's', runtime: 'claude_code', model: 'sonnet', brief: 'refactor', role: 'dev' })
    const { previous, next } = m.rerunWithModel(n.id, 'opus')
    expect(previous.status).toBe('failed')
    expect(previous.result_summary).toContain('Superseded by model swap')
    expect(next.id).not.toBe(n.id)
    expect(next.model).toBe('opus')
    expect(next.brief).toBe('refactor')
    expect(next.depth).toBe(1)
    expect(next.role).toBe('dev')
    expect(() => m.rerunWithModel(next.id, '')).toThrow(/model is required/)
    const done = m.complete(next.id, { summary: 'ok' })
    expect(() => m.rerunWithModel(done.id, 'haiku')).toThrow(/Cannot rerun a done/)
    expect(done.id).toBe(next.id)
  })

  test('per-session and active limits are enforced', () => {
    const m = mk()
    expect(() => { for (let i = 0; i < 33; i++) m.spawn({ parent_session_id: 's', runtime: 'kimi', model: 'x', brief: `b${i}` }) }).toThrow(SubagentLimitError)
    const m2 = mk()
    expect(() => { for (let i = 0; i < 9; i++) m2.spawn({ parent_session_id: 's', runtime: 'kimi', model: 'x', brief: `b${i}` }) }).toThrow(/concurrency/)
  })

  test('worktree diff summary is a read-only projection from the port; runtimeLoad is honest', () => {
    const calls: string[] = []
    const m = new SubagentManager({ now: () => 1, worktrees: { diffSummaryFor: (o, w) => { calls.push(`${o}:${w}`); return { changed_files: ['a.ts'], insertions: 3, deletions: 1, summary_text: '1 file(s) changed (+3 -1)' } } } })
    const n = m.spawn({ parent_session_id: 's', runtime: 'agy', model: 'x', brief: 'b', workspace_mode: 'worktree', worktree_branch: 'feat' })
    expect(n.workspace_mode).toBe('worktree')
    const d = m.complete(n.id, { summary: 'ok', worktree_ref: 'wt_9', owner: 'owner' })
    expect(d.diff_stat).toBe('1 file(s) changed (+3 -1)')
    expect(calls).toEqual(['owner:wt_9'])
    const load = m.runtimeLoad()
    expect(load.agy).toEqual({ working: 0, total: 1 })
    expect(load.ollama).toEqual({ working: 0, total: 0 })
  })
})

describe('exclusive-swarm-bridge', () => {
  test('native swarm is exclusive to agy and kimi', () => {
    expect([...NATIVE_SWARM_RUNTIMES]).toEqual(['agy', 'kimi'])
    expect(isSwarmRuntime('agy')).toBe(true)
    expect(isSwarmRuntime('kimi')).toBe(true)
    for (const rt of ['claude_code', 'codex', 'pi', 'gemini', 'ollama']) expect(isSwarmRuntime(rt)).toBe(false)
  })
  test('unsupported runtimes get a structured rejection recommending subagent mode', () => {
    for (const rt of ['claude_code', 'codex', 'pi', 'gemini', 'ollama'] as const) {
      const r = launchNativeSwarm({ runtime: rt, title: 't', members: [{ name: 'a', model: 'm', workspace_mode: 'inherit' }] })
      expect(r.ok).toBe(false)
      if (r.ok) throw new Error('unreachable')
      expect(r.error).toBe('SWARM_RUNTIME_UNSUPPORTED')
      expect(r.runtime).toBe(rt)
      expect(r.recommended_mode).toBe('subagent')
      expect(r.alternative).toEqual({ mode: 'subagent', max_depth: 2, reason: 'runtime_lacks_native_swarm' })
      expect(r.message).toMatch(/exclusive to agy and kimi/)
      expect(r.supported_runtimes).toEqual(['agy', 'kimi'])
    }
    const v = validateSwarmRuntime('codex')
    expect(v).toMatchObject({ ok: false, supports_native_swarm: false, recommended_mode: 'subagent' })
    expect(v.rejection?.error).toBe('SWARM_RUNTIME_UNSUPPORTED')
  })
  test('agy/kimi build a contract-valid board; members capped; empty swarm rejected', () => {
    for (const rt of ['agy', 'kimi'] as const) {
      const r = launchNativeSwarm({ runtime: rt, title: 'Ship it', members: [{ name: 'lead', model: 'big', workspace_mode: 'inherit' }, { name: 'w1', model: 'small', workspace_mode: 'branch', worktree_label: '~/w/w1' }] })
      expect(r.ok).toBe(true)
      if (!r.ok) throw new Error('unreachable')
      expect(r.board.schema).toBe('lares.exclusive_swarm.v1')
      expect(r.board.runtime).toBe(rt)
      expect(r.board.members.map((m) => m.state)).toEqual(['working', 'working'])
      expect(validateSwarmRuntime(rt)).toMatchObject({ ok: true, recommended_mode: 'swarm' })
    }
    const tooMany = launchNativeSwarm({ runtime: 'agy', title: 't', members: Array.from({ length: 12 }, (_, i) => ({ name: `m${i}`, model: 'x', workspace_mode: 'inherit' as const })) })
    expect(tooMany.ok && tooMany.board.members).toHaveLength(8)
    const empty = launchNativeSwarm({ runtime: 'agy', title: 't', members: [] })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.alternative.reason).toBe('no_members')
    const unknown = launchNativeSwarm({ runtime: 'claude', title: 't', members: [{ name: 'a', model: 'm', workspace_mode: 'inherit' }] })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.alternative.reason).toBe('unknown_runtime')
  })
  test('transitionMember records state and messages', () => {
    const r = launchNativeSwarm({ runtime: 'kimi', title: 't', members: [{ name: 'w', model: 'm', workspace_mode: 'inherit' }] })
    if (!r.ok) throw new Error('unreachable')
    const b = transitionMember(r.board, 'w', 'waiting', 'need input')
    expect(b.members[0]!.state).toBe('waiting')
    expect(b.messages).toHaveLength(1)
    expect(b.messages[0]).toMatchObject({ seq: 1, from: 'w', to: 'lead' })
    expect(transitionMember(b, 'ghost', 'killed')).toBe(b)
    expect(transitionMember(b, 'w', 'waiting').messages).toHaveLength(1)
  })
})

describe('handoff-and-rewind', () => {
  test('packageHandoff is redacted, capability-honest and bounded', () => {
    const p = packageHandoff({
      runtime: 'agy', session_id: 's1', model: 'big', cwd: '/repo', branch: 'feat', worktree_ref: 'wt', checkpoint_ref: 'chk', summary: 'Implemented auth.\nSecond line.',
      decisions: ['Use JWT', 'api_key=sk-abcdefghijklmnop1234'], open_questions: ['Rate limit?'], files_touched: ['a.ts', 'a.ts'], commands_run: ['curl -H "Authorization: Bearer ghp_abcdefghijklmno" x'], diff_summary: '+1 -0', native_swarm: true,
    }, 'codex', { now: () => '2026-12-10T00:00:00.000Z', id: () => 'ho_1' })
    expect(p.schema).toBe('lares.handoff.v1')
    expect(p.handoff_id).toBe('ho_1')
    expect(p.to).toEqual({ runtime: 'codex', can_continue_native_swarm: false, recommended_mode: 'subagent' })
    expect(p.title).toBe('Antigravity → Codex: Implemented auth.')
    expect(p.brief).toContain('exclusive to agy and kimi')
    expect(p.brief).not.toContain('sk-abcdefghijklmnop1234')
    expect(p.brief).not.toContain('ghp_abcdefghijklmno')
    expect(p.brief).toContain('[redacted]')
    expect(p.context.files_touched).toEqual(['a.ts'])
    expect(p.context.checkpoint_ref).toBe('chk')
    expect(p.decisions[1]).toContain('[redacted]')
    expect(p.truncated).toBe(false)
    const toKimi = packageHandoff({ runtime: 'agy', session_id: 's', summary: 'x', native_swarm: true }, 'kimi')
    expect(toKimi.to.can_continue_native_swarm).toBe(true)
    expect(toKimi.to.recommended_mode).toBe('swarm')
    const huge = packageHandoff({ runtime: 'pi', session_id: 's', summary: 'y'.repeat(20000) }, 'gemini')
    expect(huge.truncated).toBe(true)
    expect(huge.brief.length).toBeLessThanOrEqual(12000)
    expect(() => packageHandoff({ runtime: 'pi', session_id: '', summary: 'x' }, 'gemini')).toThrow()
    expect(() => packageHandoff({ runtime: 'pi', session_id: 's', summary: '' }, 'gemini')).toThrow()
    expect(redactHandoffSecrets('password: hunter2 and AKIAABCDEFGHIJKL and xoxb-1234567890abc')).toBe('password: [redacted] and AKIA[redacted] and xox[redacted]')
  })

  function fakePort(log: string[] = []): CheckpointPort {
    const cps: Array<Record<string, unknown>> = [{ checkpoint_ref: 'chk_1', seq: 1, created_at: 't', git_ref: 'r1', label: 'L1', run_ref: 'run_1', owner: 'o', worktree_ref: 'wt_1' }]
    return {
      listCheckpointsForRun: (o, r) => cps.filter((c) => c.run_ref === r && c.owner === o) as never,
      restoreCheckpoint: (o, c) => { log.push(`restore:${o}:${c}`); return { checkpoint: { checkpoint_ref: c, run_ref: 'run_1', worktree_ref: 'wt_1' }, worktree: { worktree_ref: 'wt_1' } } },
      createCheckpoint: (o, r, w) => { log.push(`checkpoint:${o}:${r}:${w}`); return { checkpoint_ref: 'chk_new', seq: 1, git_ref: 'r2' } },
      acquireWorktree: (o, i) => { log.push(`acquire:${o}:${i.branch}:${i.writer_run_ref}`); return { worktree_ref: 'wt_fork', branch: i.branch ?? 'b' } },
      releaseWorktree: (o, w) => { log.push(`release:${o}:${w}`); return {} },
    }
  }
  test('rewind restores in place and delegates safety to the port', () => {
    const log: string[] = []
    const r = rewindToFork(fakePort(log), { owner: 'o', run_ref: 'run_1', checkpoint_ref: 'chk_1', action: 'rewind' }, { now: () => 'T' })
    expect(r).toMatchObject({ ok: true, action: 'rewind', checkpoint_ref: 'chk_1', run_ref: 'run_1', worktree_ref: 'wt_1', restored_at: 'T' })
    expect(log).toEqual(['restore:o:chk_1'])
    expect(() => rewindToFork(fakePort(), { owner: 'o', run_ref: 'run_1', checkpoint_ref: 'chk_other', action: 'rewind' })).toThrow(/does not belong/)
    expect(() => rewindToFork(fakePort(), { owner: 'other', run_ref: 'run_1', checkpoint_ref: 'chk_1', action: 'rewind' })).toThrow(/does not belong/)
    expect(() => rewindToFork(fakePort(), { owner: 'o', run_ref: 'run_1', checkpoint_ref: 'chk_1', action: 'x' as never })).toThrow(/action/)
  })
  test('fork creates a new run line on a new worktree from the checkpoint', () => {
    const log: string[] = []
    const r = rewindToFork(fakePort(log), { owner: 'o', run_ref: 'run_1', checkpoint_ref: 'chk_1', action: 'fork', fork: { branch: 'exp/1', base_branch: 'main', workspace_ref: 'ws' } }, { now: () => 'T2', id: () => 'run_new' })
    expect(r).toMatchObject({ ok: true, action: 'fork', run_ref: 'run_1', worktree_ref: 'wt_1', forked_run_ref: 'run_new', forked_worktree_ref: 'wt_fork', restored_at: 'T2' })
    expect(log).toEqual(['restore:o:chk_1', 'acquire:o:exp/1:run_new', 'checkpoint:o:run_new:wt_fork', 'release:o:wt_fork'])
  })
})
