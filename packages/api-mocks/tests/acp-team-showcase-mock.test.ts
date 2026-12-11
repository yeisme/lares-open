import { describe, expect, test } from 'bun:test'
import { ACP_SHOWCASE_AGENTS, MockPersonalAssistantTransport, loadDevMocks } from '../src/index'

const [, codex, gemini] = ACP_SHOWCASE_AGENTS
const thread = (ref: string) => ({ kind: 'bot' as const, ref })
const showcase = () => new MockPersonalAssistantTransport('acp_team_showcase')

describe('Wave 10 mock workbench', () => {
  test('the three ACP conversations link to attributed runs, ready sessions and meaningful tool output', async () => {
    const client = showcase()
    const { snapshot } = await client.probeAndLoad()
    const sessions = await client.listAcpSessions()
    for (const a of ACP_SHOWCASE_AGENTS) {
      const profile = snapshot.bots.find(b => b.bot_ref === a.bot_ref)!
      expect(profile.display_name).toBe(a.display_name)
      expect(profile.runtime_ref).toBe(a.runtime_ref)
      expect(sessions).toContainEqual(expect.objectContaining({ runtime_ref: a.runtime_ref, job: a.job, thread_key: 'bot:' + profile.bot_ref }))
      const run = snapshot.runs.find(r => r.bot_ref === a.bot_ref)!
      expect(run.role).toBe(a.job)
      const chat = await client.listChatMessages(thread(profile.bot_ref))
      expect(chat.messages.filter(m => m.author.kind === 'user')).toHaveLength(2)
      expect(chat.messages.some(m => m.event?.refs.run_ref === run.ref)).toBe(true)
      const { steps } = await client.listRunSteps(run.ref)
      expect(steps.find(s => s.kind === 'think')?.raw_kind).toBe('agent_thought_chunk')
      expect(steps.find(s => s.kind === 'plan')?.entries).toHaveLength(4)
      expect(steps.find(s => s.tool_name === 'read_file')).toHaveProperty('locations', [a.path + ':' + a.line])
      expect(steps.find(s => s.tool_name === 'edit_file')?.diff).toEqual([{ path: a.path, old_text: a.before, new_text: a.after }])
      expect(steps.find(s => s.tool_name === 'run_command')?.detail).toContain('0 fail')
    }
    const [kernel] = await client.listKernelRuns()
    expect(kernel.hook_audits[0]).toMatchObject({ run_id: kernel.run_id, stage: 'before_tool', decision: 'allow' })
    expect(kernel.checkpoints[1].tokens_after_compact!).toBeLessThan(kernel.checkpoints[1].tokens_before_compact!)
    expect((await client.listRunCheckpoints(kernel.run_id)).checkpoints.map(c => c.checkpoint_ref)).toEqual(kernel.checkpoints.map(c => c.checkpoint_id))
  })

  for (const decision of ['approve', 'reject'] as const) test('Codex migration card and run agree after ' + decision, async () => {
    const client = showcase()
    const { snapshot } = await client.probeAndLoad()
    const chat = await client.listChatMessages(thread(codex.bot_ref))
    const card = chat.messages.at(-1)!.humanized_approval!
    expect(card).toMatchObject({ risk_tier: 2, impact_summary: expect.stringContaining('ALTER TABLE') })
    const intent = snapshot.action_intents.find(i => i.resource_id === card.approval_ref)!
    const approval = snapshot.approvals.find(a => a.approval_ref === card.approval_ref)!
    const input = { intentId: intent.resource_id, intentRevision: intent.revision, payloadDigest: card.payload_digest, proofRef: 'mock_unlock', decision, idempotencyKey: 'choice' }
    await expect(client.approveIntent({ ...input, payloadDigest: 'stale' })).rejects.toMatchObject({ code: 'approval_digest_mismatch' })
    if (decision === 'approve') await client.approveIntent(input)
    else await client.decideRunApproval({ approvalRef: approval.approval_ref, decision: 'deny', feedback: '保留观察窗口', idempotencyKey: 'choice' })
    const after = (await client.probeAndLoad()).snapshot
    expect(after.approvals.some(a => a.approval_ref === card.approval_ref)).toBe(false)
    expect(after.action_intents.find(i => i.resource_id === card.approval_ref)?.status).toBe(decision === 'approve' ? 'succeeded' : 'cancelled')
    expect(after.runs.find(r => r.ref === approval.run_ref)?.status).toBe(decision === 'approve' ? 'completed' : 'cancelled')
    expect((await client.listRunSteps(approval.run_ref)).steps.at(-1)?.status).toBe(decision === 'approve' ? 'done' : 'skipped')
    await expect(client.approveIntent(input)).rejects.toMatchObject({ code: 'approval_digest_mismatch' })
  })

  test('each ACP reply links new steps and replaying the same input does not duplicate them', async () => {
    const client = showcase()
    for (const a of ACP_SHOWCASE_AGENTS) {
      const input = { thread: thread(a.bot_ref), body: '复核边界条件', idempotencyKey: a.job }
      const sent = await client.postChatMessage(input)
      const { messages } = await client.listChatMessages(input.thread, sent.message.seq)
      expect(messages.at(-1)?.body).toContain(input.body)
      const run = messages.at(-1)!.run_pill!.run_ref
      expect(sent.snapshot.runs.find(r => r.ref === run)?.bot_ref).toBe(a.bot_ref)
      const { steps } = await client.listRunSteps(run)
      const edit = steps.find(s => s.diff?.length)!
      expect(edit.diff![0].path).toContain('test')
      expect(edit.diff![0].new_text).not.toBe(a.after)
      expect(steps.map(s => s.kind)).toEqual(expect.arrayContaining(['think', 'plan', 'tool_call']))
      const replay = await client.postChatMessage(input)
      expect(replay.message).toEqual(sent.message)
      expect(replay.snapshot.runs.length).toBe(sent.snapshot.runs.length)
      await expect(client.postChatMessage({ ...input, body: '不同请求' })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    }
    expect((await client.listAcpSessions()).map(s => s.turn_count)).toEqual([3, 3, 3])
  })

  test('Herdr screens share the pane branch, cwd and state; input updates only its targeted terminal', async () => {
    const client = showcase()
    const { snapshot } = await client.probeAndLoad()
    const panes = snapshot.herdr_panes.filter(p => p.pane_ref.startsWith('pane_w10_'))
    expect(panes.map(p => p.branch)).toEqual(['feat/w10-macos-composer', 'fix/sse-replay'])
    expect(panes.map(p => p.state)).toEqual(['working', 'idle'])
    for (const p of panes) {
      const wt = snapshot.worktrees.find(w => w.worktree_ref === p.worktree_ref)!
      expect(wt.worktree_path_label).toBe(p.labels!.cwd)
      const screen = await client.getHerdrTerminalProjection(p.pane_ref)
      expect(screen.lines[0]).toContain(wt.branch)
      expect(screen.lines[screen.cursor_line]).toBe(p.labels!.last_output)
    }
    const input = { paneRef: panes[0].pane_ref, key: 'ctrl_c' as const, idempotencyKey: 'interrupt' }
    const before = await client.getHerdrTerminalProjection(panes[1].pane_ref)
    const receipt = await client.sendHerdrKey(input)
    expect(await client.sendHerdrKey(input)).toEqual(receipt)
    await expect(client.sendHerdrKey({ ...input, key: 'enter' })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    const after = await client.getHerdrTerminalProjection(input.paneRef)
    expect(after.state).toBe('idle')
    expect(after.lines.at(-1)).toContain('^C')
    expect(await client.getHerdrTerminalProjection(panes[1].pane_ref)).toEqual(before)
  })

  test('team history, inline pilot decision and member-first relay stay in the selected team', async () => {
    const client = showcase()
    const { snapshot } = await client.probeAndLoad()
    for (const name of ['全栈研发战队', '高管总办']) {
      const team = snapshot.agent_teams.find(t => t.display_name === name)!
      const thread = { kind: 'team' as const, ref: team.team_ref }
      const history = await client.listChatMessages(thread)
      expect(history.messages.some(m => m.body.includes('/draft'))).toBe(false)
      const refs = team.members.map(m => m.member_ref)
      expect(new Set(history.messages.filter(m => m.author.kind === 'bot').map(m => m.author.ref))).toEqual(new Set(refs))
      if (name === '全栈研发战队') {
        const decision = history.messages.at(-1)!.humanized_approval!
        expect(snapshot.action_intents.find(a => a.resource_id === decision.approval_ref)?.status).toBe('awaiting_approval')
      }
      const target = snapshot.bots.find(b => b.bot_ref === refs.at(-1))!
      for (const body of ['汇总试点意见', '@' + target.display_name + ' 先给风险判断']) {
        const sent = await client.postChatMessage({ thread, body, idempotencyKey: name + body })
        const replies = await client.listChatMessages(thread, sent.message.seq)
        expect(replies.messages[0].author.ref).toBe(body.startsWith('@') ? target.bot_ref : refs[0])
        expect(new Set(replies.messages.map(m => m.author.ref))).toEqual(new Set(refs))
        expect(new Set(replies.messages.map(m => m.body)).size).toBe(refs.length)
      }
    }
  })

  test('HTTP routes honor methods, isolate session restart and return linked checkpoint metadata', async () => {
    expect(await loadDevMocks({ search: '?mode=live' })).toBeNull()
    const bundle = await loadDevMocks({ search: '?mode=mock&scenario=acp_team_showcase' })
    const fetch = bundle!.createMockFetch()
    const path = '/v1/runtimes/acp/sessions'
    const list = async () => (await (await fetch(path)).json()).sessions
    const sessions = await list()
    expect(sessions).toHaveLength(3)
    const restart = path + '/' + sessions[0].session_id + '/restart'
    expect((await fetch(restart)).status).toBe(405)
    expect((await fetch(restart, { method: 'POST' })).ok).toBe(true)
    expect((await list())[0].turn_count).toBe(0)
    expect((await list())[1]).toEqual(sessions[1])
    expect((await fetch(path + '/missing/restart', { method: 'POST' })).status).toBe(404)
    const { runs } = await (await fetch('/v1/kernel/runs')).json()
    const result = await (await fetch('/v1/runs/' + runs[0].run_id + '/checkpoints')).json()
    expect(result.checkpoints).toHaveLength(2)
    expect(result.step_checkpoints[0].checkpoint_ref).toBe(runs[0].checkpoints[1].checkpoint_id)
    expect((await fetch('/v1/runs/missing/checkpoints')).status).toBe(404)
    expect((await fetch('/healthz')).ok).toBe(true)
  })

  test('both web providers select agent team ops for the plain mock URL and keep explicit normal intact', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    try {
      for (const [search, expected] of [['?mode=mock', 'agent_team_ops'], ['?mode=mock&scenario=normal', 'normal'], ['?mode=live', 'normal']]) {
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { search } } })
        expect(new MockPersonalAssistantTransport('normal').getScenario()).toBe(expected)
        if (search.includes('mode=mock')) expect(new MockPersonalAssistantTransport().getScenario()).toBe(expected)
      }
    } finally {
      if (previous) Object.defineProperty(globalThis, 'window', previous)
      else Reflect.deleteProperty(globalThis, 'window')
    }
  })

  test('named scenarios retain their seeds and switching scenarios resets interactions', async () => {
    const client = new MockPersonalAssistantTransport()
    expect(client.getScenario()).toBe('acp_team_showcase')
    const session = (await client.listAcpSessions())[0]
    await client.restartAcpSession(session.session_id)
    for (const scenario of ['normal', 'plan_v1', 'empty', 'agent_team_legacy', 'locked'] as const) {
      client.setScenario(scenario)
      const { snapshot } = await client.probeAndLoad()
      expect(await client.listAcpSessions()).toEqual([])
      expect(snapshot.bots.some(b => b.bot_ref === gemini.bot_ref)).toBe(false)
      if (scenario === 'normal') expect(snapshot.bots.some(b => b.bot_ref === 'bot_hermes_steward')).toBe(true)
      if (scenario === 'empty') expect(snapshot.runs).toHaveLength(0)
      if (scenario === 'locked') expect(snapshot.device_locked).toBe(true)
    }
    client.setScenario('acp_team_showcase')
    expect((await client.listAcpSessions())[0]).toEqual(session)
    expect(await (await loadDevMocks({ search: '?mode=mock&scenario=normal' }))!.createMockFetch()('/v1/runtimes/acp/sessions').then(r => r.json())).toEqual({ sessions: [] })
  })
})
