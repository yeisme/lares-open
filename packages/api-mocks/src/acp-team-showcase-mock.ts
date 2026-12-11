import { TransportClientError } from '@pa/api-client/errors'
import type { ChatPage, ChatThreadRef } from '@pa/api-client/bot-hub'
import type { HerdrKey, HerdrKeyResult, HerdrTerminalProjection } from '@pa/api-client/office-evolution-api'
import type { ActionIntentItem, AgentTeamItem, AssistantEvent, BotProfileItem, ChatMessageItem, CheckpointItemView, HerdrAgentProjectionItem, ProductRunItem, RunStepItem, UiSnapshot } from '@pa/contracts'
import type { MockSessionsLedger } from './sessions-mock'
import { MOCK_BOT_LIMITS } from './bot-hub-mock'

import { ACP_SHOWCASE_AGENTS } from './personal-assistant-mock'
export { ACP_SHOWCASE_AGENTS, handleAcpShowcaseRequest } from './personal-assistant-mock'

const at = '2026-12-02T02:10:00.000Z'
const before = (time: string, ms: number) => new Date(Date.parse(time) - ms).toISOString()
const goalRef = 'goal_w10_workbench'
const migration = 'ALTER TABLE run_events ADD CONSTRAINT run_events_owner_seq_key UNIQUE USING INDEX run_events_owner_seq_idx;'
const migrationRef = 'approval_w10_event_index'
const decisionRef = 'decision_w10_composer_pilot'
const engineering = 'team_w10_fullstack'
const executive = 'team_w10_executive'

type Agent = typeof ACP_SHOWCASE_AGENTS[number]
const followups = {
  architect: { path: 'server/tests/replay.test.ts', line: 38, before: 'expect(replay(events, 41)).toHaveLength(1)',
    after: 'expect(replay(events, 41).map(event => event.seq)).toEqual([42])',
    reply: '我把回归断言从条数改成具体序号。即使回放返回一条错误的旧事件，现在测试也能发现。' },
  code: { path: 'server/tests/event-page.test.ts', line: 56, before: 'expect(page).toHaveLength(50)',
    after: 'expect(page).toHaveLength(50)\nexpect(page.every(row => row.owner === owner && row.seq > cursor)).toBe(true)',
    reply: '我补了分页边界检查，每条记录都属于当前 owner，序号严格大于上一页游标。这轮只验证查询。' },
  design: { path: 'apps/web/tests/composer-layout.test.tsx', line: 22, before: "expect(sendButton).toBeVisible()",
    after: "expect(sendButton).toBeVisible()\nawait user.tab()\nexpect(sendButton).toHaveFocus()",
    reply: '我补了窄窗键盘用例：附件按钮之后按 Tab 能到发送按钮，输入区的焦点环仍然可见。' },
} as const
const [claude, codex, gemini] = ACP_SHOWCASE_AGENTS
const initialRun = (agent: Agent) => 'run_w10_' + agent.job
const teamMembers = [
  { ref: 'bot_w10_planner', name: '产品规划师', team: engineering, role: 'lead', hue: 42, reply: '首轮验收只看两个动作：在窄窗里附文件，然后用键盘发送。草稿恢复单列为下个迭代。' },
  { ref: 'bot_w10_architect', name: '全栈架构师', team: engineering, role: 'member', hue: 205, reply: '输入组件只持有草稿；提交沿用消息幂等键。我会用重复回执验证列表只插入一次。' },
  { ref: 'bot_w10_qa', name: '质量审计员', team: engineering, role: 'reviewer', hue: 153, reply: '验收清单：390px 窄窗、中文输入法选词回车、断线重发。三项都通过才扩大试点。' },
  { ref: 'bot_w10_chief', name: '幕僚长', team: executive, role: 'lead', hue: 330, reply: '建议把本周两个工程人日留给回放可靠性，下周二按重复事件率复核是否扩量。' },
  { ref: 'bot_w10_intel', name: '情报分析师', team: executive, role: 'member', hue: 178, reply: '试点的 18 次重连中有 3 次出现重复事件。样本来自桌面端，移动端还缺一轮观测。' },
] as const

function fail(code: 'invalid_argument' | 'idempotency_conflict' | 'not_found', message: string): never {
  throw new TransportClientError({ code, message, retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_w10_mock' })
}

function bot(ref: string, name: string, summary: string, hue: number, runtime_ref = 'rt_fake'): BotProfileItem {
  return { bot_ref: ref, display_name: name, role_summary: summary, job: 'custom', avatar_hue: hue, runtime_ref,
    authority: 'product_run_facade', canonical_chat_ref: 'chat_' + ref, live_owner_state: 'idle', delivery_state: 'delivered',
    status_note: summary, updated_at: at, revision: 1, editable: true }
}

function team(ref: string, name: string, purpose: string): AgentTeamItem {
  const members = teamMembers.filter(m => m.team === ref)
  return { schema: 'assistant.agent_team.v1', team_ref: ref, display_name: name, purpose, state: 'active', lead_bot_ref: members[0].ref,
    members: members.map(m => ({ member_ref: m.ref, kind: 'bot', role: m.role, joined_at: at })), collaboration_mode: 'sequential',
    policy: { max_concurrent_runs: 2, approval_tier_ceiling: 2, budget_units: 80, escalation: 'ask_approval' },
    usage: { active_runs: 0, budget_used: 0 }, revision: 1, created_at: at, updated_at: at }
}

function intent(ref: string, session: string, title: string, summary: string, tier: 1 | 2): ActionIntentItem {
  return { resource_id: ref, assistant_session_id: session, goal_ref: goalRef, revision: 1, status: 'awaiting_approval',
    origin: 'typed_explicit', effect: tier === 2 ? 'schema.migrate' : 'pilot.select', explicitness: 'explicit', target_owner: tier === 2 ? 'mock.database' : engineering,
    risk_tier: tier, sensitivity: 'personal', payload_digest: tier === 2 ? 'sha256:853d9ac4e19b8760' : 'sha256:6792fabc5a10e836',
    preview_title: title, preview_summary: summary, redacted_preview: '待确认的试点决策', required_authentication: tier === 2 ? 'device_unlock' : 'session_authenticated',
    grounding_state: 'grounded', source_refs: [session], idempotency_key: ref, correlation_id: ref, created_at: at, updated_at: at }
}

const paneSpecs = [
  { id: 'composer', branch: 'feat/w10-macos-composer', state: 'working', agent: gemini, lines: ['$ bun run dev:web', 'VITE ready · watching ComposerSurface.tsx', 'hmr update /src/components/ComposerSurface.tsx'] },
  { id: 'replay', branch: 'fix/sse-replay', state: 'idle', agent: claude, lines: ['$ bun test server/tests/replay.test.ts', '(pass) reconnect starts after the acknowledged cursor', '12 pass · 0 fail', '$ '] },
] as const
const paneRef = (id: string) => 'pane_w10_' + id
const treeRef = (id: string) => 'wt_w10_' + id
const treePath = (id: string) => '~/Developer/lares-worktrees/' + id

type Step = RunStepItem & { locations?: string[] }
function stepsFor(agent: Agent, ref: string, topic: string, time: string, followup = false): Step[] {
  const change = followup ? followups[agent.job] : agent
  const plan = followup ? ['定位现有回归用例', '核对断言覆盖范围', '补充边界断言', '运行定向测试'] : agent.plan
  const base = (seq: number, kind: Step['kind'], title: string): Step => ({ schema: 'assistant.run_step.v1', step_ref: ref + '_s' + seq,
    run_ref: ref, seq, kind, raw_kind: kind, title, status: 'done', started_at: before(time, (6 - seq) * 1000), ended_at: before(time, (5 - seq) * 1000), artifact_refs: [], source: 'control_plane_synth' })
  const loc = [change.path + ':' + change.line]
  return [
    { ...base(1, 'think', '核对请求与现有实现'), raw_kind: 'agent_thought_chunk', detail: topic + '。' + agent.findings },
    { ...base(2, 'plan', '计划 4/4'), entries: plan.map(content => ({ content, status: 'completed', priority: 'medium' })) },
    { ...base(3, 'tool_call', '读取实现'), tool_name: 'read_file', detail: change.before, locations: loc },
    { ...base(4, 'tool_call', '更新 ' + change.path.split('/').at(-1)), tool_name: 'edit_file', locations: loc,
      diff: [{ path: change.path, old_text: change.before, new_text: change.after }] },
    { ...base(5, 'tool_call', '运行回归测试'), tool_name: 'run_command', detail: '$ ' + agent.test + '\n' + agent.output + '\nexit 0' },
  ]
}

function runFor(agent: Agent, ref: string, summary: string, time: string, steps: Step[], pending = false): ProductRunItem {
  return { ref, owner_ref: 'yeisme', goal_ref: goalRef, role: agent.job, status: pending ? 'waiting_approval' : 'completed', trigger: 'user',
    session_authority: 'personal_assistant_api_session', idempotency_key: ref, summary, revision: 1, bot_ref: agent.bot_ref, runtime_ref: agent.runtime_ref,
    step_summary: { current_kind: steps.at(-1)?.kind, current_title: steps.at(-1)?.title, done: steps.filter(s => s.status === 'done').length, total: steps.length, source: 'control_plane_synth' },
    created_at: steps[0].started_at, updated_at: time }
}

function checkpoints() {
  const run = initialRun(claude)
  return ['游标边界已拆分', '重连回归通过，已压缩上下文'].map((label, i) => {
    const ref = 'chk_w10_replay_' + (i + 1)
    return { checkpoint_ref: ref, worktree_ref: treeRef('replay'), run_ref: run, seq: i + 1, git_ref: 'refs/pa/checkpoints/' + run + '/' + (i + 1),
      label, diff_summary: { changed_files: [i ? 'server/tests/replay.test.ts' : claude.path], insertions: i ? 12 : 2, deletions: i ? 0 : 1, summary_text: label },
      created_at: i ? at : before(at, 1000), checkpoint_id: ref, run_id: run, step_index: i ? 5 : 4, step_label: label, phase: i ? 'compaction' as const : 'tool_call' as const,
      status: 'completed' as const, summary: label, can_resume: true, can_fork: true,
      ...(i ? { compaction_applied: true, tokens_before_compact: 14280, tokens_after_compact: 3680 } : {}) } satisfies CheckpointItemView & Record<string, unknown>
  })
}

function sessionFor(agent: Agent) {
  return { session_id: 'sess_' + agent.bot_ref, thread_key: 'bot:' + agent.bot_ref, display_name: agent.display_name, runtime_ref: agent.runtime_ref, job: agent.job,
    state: 'ready' as const, protocol_version: '1', capabilities: ['thought', 'plan', 'diff', 'cancel', 'approvals'], ephemeral: true,
    uptime_ms: 420000, turn_count: 2, last_update_at: at }
}

type MessageContent = Pick<ChatMessageItem, 'body' | 'author'> & Partial<Pick<ChatMessageItem, 'event' | 'humanized_approval' | 'run_pill' | 'attachments'>>
const user = (body: string): MessageContent => ({ body, author: { kind: 'user' } })
const says = (ref: string, body: string): MessageContent => ({ body, author: { kind: 'bot', ref } })
function card(ref: string, action: ActionIntentItem): MessageContent {
  return { ...says(ref, action.preview_title), humanized_approval: { approval_ref: action.resource_id, voice_prompt: action.preview_title,
    impact_summary: action.preview_summary, payload_digest: action.payload_digest, risk_tier: action.risk_tier } }
}
function runMessage(run: ProductRunItem): MessageContent {
  return { body: run.summary!, author: { kind: 'system' }, event: { type: 'run_started', raw_type: 'run_started', refs: { run_ref: run.ref, bot_ref: run.bot_ref } } }
}

/** One mock control plane. Restart, approvals, messages and key presses are local to its transport. */
export class AcpTeamShowcaseMock {
  private readonly sessions = ACP_SHOWCASE_AGENTS.map(sessionFor)
  private readonly threads = new Map<string, ChatMessageItem[]>()
  private readonly steps = new Map<string, Step[]>()
  private readonly screens = new Map<string, HerdrTerminalProjection>()
  private readonly posted = new Map<string, { digest: string; message: ChatMessageItem }>()
  private readonly keys = new Map<string, { key: HerdrKey; result: HerdrKeyResult }>()
  readonly migrationApproval = { approval_ref: migrationRef, run_ref: initialRun(codex), status: 'pending', revision: 1,
    subagent_label: 'Tier 2 · ALTER TABLE 绑定唯一索引', created_at: at, updated_at: at }

  private append(thread: ChatThreadRef, item: MessageContent, time: string) {
    const rows = this.threads.get(thread.ref) ?? []
    const seq = rows.length + 1
    const message: ChatMessageItem = { schema: 'assistant.chat_message.v1', thread, seq, message_ref: 'msg_' + thread.ref + '_' + seq,
      kind: item.event ? 'event' : 'text', created_at: time, ...item, ...(item.author.kind === 'user' ? { delivery_state: 'delivered' } : {}) }
    rows.push(message)
    this.threads.set(thread.ref, rows)
    return message
  }

  seed(snapshot: UiSnapshot, ledger: MockSessionsLedger) {
    snapshot.generated_at = at
    const ddl = intent(migrationRef, this.sessions[1].session_id, '允许 Codex 给事件表挂接唯一约束吗？', migration, 2)
    const pilot = intent(decisionRef, engineering, '先向桌面试点组开放新版输入框？', '限 10 位试用者。质量审计员复核输入法与断线重发后，再决定是否扩大范围。', 1)
    snapshot.goals.push({ ref: goalRef, owner_ref: 'yeisme', title: '验证工作台输入与事件回放', success_criteria: '试点确认键盘操作和重连回放通过',
      status: 'active', revision: 1, created_at: at, updated_at: at, next_check_at: '2026-12-03T02:10:00Z' })
    snapshot.action_intents.push(ddl, pilot)
    for (const agent of ACP_SHOWCASE_AGENTS) {
      const thread = { kind: 'bot' as const, ref: agent.bot_ref }
      const profile = bot(thread.ref, agent.display_name, agent.job + ' · ' + agent.subject, agent.hue, agent.runtime_ref)
      const ref = initialRun(agent)
      const steps = stepsFor(agent, ref, agent.subject, at)
      if (agent === codex) steps.push({ ...steps[4], seq: 6, step_ref: ref + '_s6', kind: 'approval_wait', raw_kind: 'approval_wait',
        title: '等待 Tier 2 迁移确认', status: 'running', detail: migration, ended_at: undefined, tool_name: undefined })
      const run = runFor(agent, ref, agent.subject, at, steps, agent === codex)
      const pane = paneSpecs.find(p => p.agent === agent)
      if (pane) {
        run.worktree_ref = treeRef(pane.id)
        run.herdr_terminal_id = 'term_w10_' + pane.id
      }
      this.steps.set(ref, steps)
      snapshot.runs.push(run)
      const history = [user(agent.prompts[0]), says(thread.ref, agent.findings), user(agent.prompts[1]), runMessage(run), says(thread.ref, agent.reply)]
      history.forEach((item, i) => this.append(thread, item, before(at, (4 - i) * 15000)))
      if (agent === codex) this.append(thread, card(thread.ref, ddl), at)
      profile.last_message = { author_kind: 'bot', preview: agent === codex ? ddl.preview_title : agent.reply, at }
      snapshot.bots.push(profile)
    }
    for (const m of teamMembers) snapshot.bots.push(bot(m.ref, m.name, m.reply, m.hue))
    snapshot.agent_teams.push(team(engineering, '全栈研发战队', '桌面输入体验与后端回放的试点交付'), team(executive, '高管总办', '每周运行情报与资源决策'))
    const eng = { kind: 'team' as const, ref: engineering }
    this.append(eng, user('本周要试点新的输入区，先定交付边界和验收条件。'), at)
    for (const m of teamMembers.filter(m => m.team === engineering)) this.append(eng, says(m.ref, m.reply), at)
    this.append(eng, card(teamMembers[0].ref, pilot), at)
    const exec = { kind: 'team' as const, ref: executive }
    this.append(exec, user('周会前给我一页简报：风险有多大，资源要放在哪？'), at)
    this.append(exec, says(teamMembers[4].ref, teamMembers[4].reply), at)
    this.append(exec, says(teamMembers[3].ref, teamMembers[3].reply), at)
    for (const spec of paneSpecs) {
      const id = paneRef(spec.id)
      const path = treePath(spec.id)
      const pane: HerdrAgentProjectionItem = { pane_ref: id, terminal_id: 'term_w10_' + spec.id, workspace_ref: 'ws_lares', agent_ref: spec.agent.bot_ref,
        agent_session_ref: 'herdr_' + spec.id, run_ref: initialRun(spec.agent), worktree_ref: treeRef(spec.id), branch: spec.branch, state: spec.state,
        state_seq: 1, source: 'personal-assistant', resume_capability: 'available', last_seen_at: at, transcript_available: true, pty_available: true,
        template_name: spec.agent.display_name, machine_ref: 'mac_studio', labels: { cwd: path, title: spec.branch, last_output: spec.lines.at(-1)! } }
      snapshot.herdr_panes.push(pane)
      ledger.addWorktree({ worktree_ref: treeRef(spec.id), workspace_ref: pane.workspace_ref, repo_name: 'lares', branch: spec.branch, base_branch: 'develop',
        worktree_path_label: path, lease_status: 'active', readonly_run_refs: [], ahead_count: 1, behind_count: 0, dirty_file_count: 1, revision: 1, updated_at: at })
      const lines = [path + ' (' + spec.branch + ')', ...spec.lines]
      this.screens.set(id, { schema: 'assistant.herdr_terminal_projection.v1', pane_ref: id, workspace_ref: pane.workspace_ref, state: pane.state,
        resume_capability: 'available', lines, cursor_line: lines.length - 1 })
    }
    for (const cp of checkpoints()) ledger.addCheckpoint(cp)
    return snapshot
  }

  listAcpSessions() { return structuredClone(this.sessions) }

  restartAcpSession(id: string) {
    const session = this.sessions.find(s => s.session_id === id)
    if (!session) fail('not_found', 'Unknown ACP session.')
    Object.assign(session, { turn_count: 0, uptime_ms: 0, last_update_at: new Date().toISOString() })
    return { ok: true, session_id: id, message: '已重启模拟 ACP 会话' }
  }

  listKernelRuns() {
    const ref = initialRun(claude)
    return [{ run_id: ref, title: claude.subject, bot_name: claude.display_name, status: 'completed' as const, updated_at: at, checkpoints: checkpoints(),
      hook_audits: [{ audit_id: 'hook_w10_write_scope', run_id: ref, stage: 'before_tool' as const, hook_name: 'worktree_write_scope', decision: 'allow' as const,
        latency_ms: 3, reason: '修改位于当前 worktree 内', target: claude.path, timestamp: at }],
      guard: { run_id: ref, state: 'healthy' as const, loop_detected: false, repeated_tool_calls: 0, max_repeated_calls: 3,
        tokens_used: 3680, token_budget: 32000, cost_usd_used: 0, cost_usd_budget: 1, steps_used: 5, max_steps: 16, can_override_budget: false } }]
  }

  listSteps(runRef: string) { const rows = this.steps.get(runRef); return rows && structuredClone(rows) }
  screen(id: string) { const s = this.screens.get(id); return s && structuredClone(s) }

  sendKey(snapshot: UiSnapshot, id: string, key: HerdrKey, idempotencyKey: string) {
    const screen = this.screens.get(id)
    if (!screen) return undefined
    const replayKey = id + ':' + idempotencyKey
    const previous = this.keys.get(replayKey)
    if (previous) {
      if (previous.key !== key) fail('idempotency_conflict', 'Same key with a different keystroke.')
      return { ...previous.result }
    }
    const pane = snapshot.herdr_panes.find(p => p.pane_ref === id)!
    if (key === 'ctrl_c') screen.state = pane.state = 'idle'
    const input = { ctrl_c: '^C', esc: 'Escape', tab: 'Tab', up: '↑', down: '↓', left: '←', right: '→', enter: '↵' }[key]
    screen.lines = [...screen.lines.slice(-39), key === 'ctrl_c' ? '^C  $ ' : '❯ ' + input]
    screen.cursor_line = screen.lines.length - 1
    pane.labels = { ...pane.labels, last_output: screen.lines.at(-1)! }
    pane.last_seen_at = new Date().toISOString()
    const result = { pane_ref: id, accepted: true, projection_revision: ++pane.state_seq }
    this.keys.set(replayKey, { key, result })
    return { ...result }
  }

  listMessages(thread: ChatThreadRef, after: number): ChatPage | undefined {
    const rows = this.threads.get(thread.ref)
    if (!rows || rows[0]?.thread.kind !== thread.kind) return undefined
    const rest = rows.filter(m => m.seq > after)
    const messages = structuredClone(rest.slice(0, 200))
    return { messages, nextAfterSeq: messages.at(-1)?.seq ?? after, hasMore: rest.length > messages.length }
  }

  post(snapshot: UiSnapshot, thread: ChatThreadRef, body: string, attachments: string[], key: string, emit: (event: AssistantEvent) => void) {
    const rows = this.threads.get(thread.ref)
    if (!rows || rows[0]?.thread.kind !== thread.kind) return undefined
    const text = body.trim()
    if (!text || text.length > MOCK_BOT_LIMITS.max_message_chars) fail('invalid_argument', 'Message body is empty or too long.')
    const digest = JSON.stringify([thread.kind, thread.ref, text, attachments])
    const prev = this.posted.get(key)
    if (prev) {
      if (prev.digest !== digest) fail('idempotency_conflict', 'Same key with a different chat turn.')
      return structuredClone(prev.message)
    }
    const time = new Date().toISOString()
    const message = this.append(thread, { ...user(text), ...(attachments.length ? { attachments } : {}) }, time)
    const agent = ACP_SHOWCASE_AGENTS.find(a => a.bot_ref === thread.ref)
    const subject = '关于「' + text.slice(0, 72) + '」'
    if (agent) {
      const ref = initialRun(agent) + '_turn_' + message.seq
      const steps = stepsFor(agent, ref, subject, time, true)
      const run = runFor(agent, ref, subject + '，' + agent.subject, time, steps)
      this.steps.set(ref, steps)
      snapshot.runs.unshift(run)
      this.append(thread, runMessage(run), time)
      const reply = subject + '，' + followups[agent.job].reply
      this.append(thread, { ...says(thread.ref, reply), run_pill: { run_ref: ref, status: 'completed', quiet_label: '查看本轮验证' } }, time)
      const profile = snapshot.bots.find(b => b.bot_ref === thread.ref)!
      profile.last_message = { author_kind: 'bot', preview: reply, at: time }
      const session = this.sessions.find(s => s.runtime_ref === agent.runtime_ref)!
      session.turn_count++
      session.last_update_at = time
    } else {
      const team = snapshot.agent_teams.find(t => t.team_ref === thread.ref)!
      const members = team.members.flatMap(m => snapshot.bots.filter(b => b.bot_ref === m.member_ref))
      const mentioned = members.filter(m => text.includes('@' + m.display_name) || text.includes('@' + m.bot_ref))
      const relay = [...mentioned, ...members.filter(m => !mentioned.includes(m))]
      for (const [index, member] of relay.entries()) {
        const contribution = teamMembers.find(m => m.ref === member.bot_ref)?.reply ?? member.role_summary
        const prefix = index ? '接着' + relay[index - 1].display_name + '的意见，' : subject + '，'
        this.append(thread, says(member.bot_ref, prefix + contribution), time)
      }
    }
    this.posted.set(key, { digest, message })
    for (const m of rows.slice(message.seq - 1)) emit({ schema: 'assistant.event.v1', event_id: 'evt_' + m.message_ref, event_type: 'chat.message_posted',
      aggregate_ref: thread.ref, aggregate_revision: m.seq, source: 'product', occurred_at: time, correlation: { [thread.kind + '_ref']: thread.ref },
      data: { thread_kind: thread.kind, seq: m.seq, message_ref: m.message_ref, author_kind: m.author.kind, kind: m.kind } })
    return structuredClone(message)
  }

  settleMigration(snapshot: UiSnapshot, approved: boolean, time: string) {
    const run = snapshot.runs.find(r => r.ref === initialRun(codex))!
    const step = this.steps.get(run.ref)!.at(-1)!
    step.status = approved ? 'done' : 'skipped'
    step.ended_at = time
    step.title = approved ? '模拟迁移已验证' : '迁移已取消'
    run.status = approved ? 'completed' : 'cancelled'
    run.summary = approved ? '模拟库已绑定唯一约束，索引验证通过。' : '已取消迁移，模拟库保留原结构。'
    run.revision++
    run.updated_at = time
    run.step_summary = { ...run.step_summary!, current_title: step.title, done: approved ? 6 : 5 }
    const action = snapshot.action_intents.find(a => a.resource_id === migrationRef)!
    action.status = approved ? 'succeeded' : 'cancelled'
    action.revision++
    action.updated_at = time
    if (approved) action.receipt_ref = 'rcpt_w10_index'
  }
}
