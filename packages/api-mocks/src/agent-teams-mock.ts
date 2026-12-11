import type {
  AgentTeamItem,
  AgentTeamMember,
  ApiErrorPayload,
  AssistantEvent,
  HerdrAgentProjectionItem,
  ProductRunItem,
  UiSnapshot,
} from '@pa/contracts'
import { TEAM_COLLABORATION_MODES } from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import { type AgentTeamMutation, type AgentTeamMutationResult, type TeamPlaybookSummary } from '@pa/api-client/agent-teams'

export const MOCK_TEAM_LIMITS = { max_subagent_depth: 1, max_team_members: 8 } as const

/** 与服务端 TEAM_PLAYBOOKS 的 id 一一对应；演示数据只给名字和一句话 */
export const MOCK_TEAM_PLAYBOOKS: readonly TeamPlaybookSummary[] = [
  { playbook_id: 'research-implement-review', name: '调研 → 实现 → 评审', summary: '先摸清情况，再在隔离工作区里改，最后独立评审并验证。' },
  { playbook_id: 'parallel-scout-synthesize', name: '并行侦察与汇总', summary: '几个成员同时查不同方向，组长汇总成一份结论。' },
  { playbook_id: 'bug-hunt-verify', name: '定位 → 最小修复 → 验证', summary: '先找到根因，只做最小改动，再跑验证。' },
  { playbook_id: 'daily-triage-digest', name: '每日收件分拣', summary: '把当天的消息分成要处理、要知道、可忽略三类。' },
]

const ACTIVE_RUN_STATUSES = new Set(['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required'])

function fail(code: ApiErrorPayload['code'], message: string, recovery = 'inspect_status'): never {
  throw new TransportClientError({ code, message, retryable: false, recovery, correlation_id: `corr_mock_${code}` })
}

/** 与后端一致：活跃 Run 数按快照现算，unknown 也占并发。 */
export function recomputeTeamUsage(snapshot: UiSnapshot): UiSnapshot {
  return {
    ...snapshot,
    agent_teams: snapshot.agent_teams.map((team) => ({
      ...team,
      usage: {
        ...team.usage,
        active_runs: snapshot.runs.filter((r) => r.team_ref === team.team_ref && ACTIVE_RUN_STATUSES.has(r.status)).length,
      },
    })),
  }
}

function assertTeamCanRun(team: AgentTeamItem) {
  if (team.usage.active_runs >= team.policy.max_concurrent_runs) {
    fail('team_capacity_exceeded', `Team ${team.team_ref} is at max_concurrent_runs.`, 'wait_or_stop_run')
  }
  if (team.usage.budget_used >= team.policy.budget_units) {
    fail('team_budget_exhausted', `Team ${team.team_ref} has no budget units left.`, 'adjust_policy')
  }
}

function replaceTeam(snapshot: UiSnapshot, team: AgentTeamItem): UiSnapshot {
  return { ...snapshot, agent_teams: snapshot.agent_teams.map((t) => (t.team_ref === team.team_ref ? team : t)) }
}

function touch(team: AgentTeamItem, nowIso: string): AgentTeamItem {
  return { ...team, revision: team.revision + 1, updated_at: nowIso }
}

function memberKindOf(snapshot: UiSnapshot, ref: string): AgentTeamMember['kind'] | null {
  if (snapshot.bots.some((b) => b.bot_ref === ref)) return 'bot'
  if (snapshot.herdr_panes.some((p) => p.pane_ref === ref)) return 'herdr_agent'
  return null
}

export interface MockTeamLedger {
  runs: Map<string, string>
  teams: Map<string, { digest: string; teamRef: string }>
}

/**
 * Mock 编队写入：错误顺序与后端合同一致（paused → tier → capacity → budget）。
 * 只在内存中改快照，不写任何 Web Storage。
 */
export function applyMockTeamMutation(
  snapshot: UiSnapshot,
  mutation: AgentTeamMutation,
  idempotencyKey: string,
  ledger: MockTeamLedger,
  writerKilled: boolean,
): AgentTeamMutationResult {
  if (writerKilled) fail('writer_unavailable', 'Writer kill-switch is active; team writes are blocked.', 'wait_for_writer')
  const nowIso = new Date().toISOString()
  const snap = recomputeTeamUsage(snapshot)

  if (mutation.op === 'create') {
    const digest = JSON.stringify(mutation)
    const prior = ledger.teams.get(idempotencyKey)
    if (prior) {
      if (prior.digest !== digest) fail('idempotency_conflict', 'Same Idempotency-Key used with a different team payload.')
      return { snapshot: snap, team: snap.agent_teams.find((t) => t.team_ref === prior.teamRef), replayed: true }
    }
    if (!mutation.displayName.trim()) fail('invalid_argument', 'Team display_name is required.')
    if (!snap.bots.some((b) => b.bot_ref === mutation.leadBotRef)) fail('not_found', 'Lead bot not found.')
    const members: AgentTeamMember[] = [{ member_ref: mutation.leadBotRef, kind: 'bot', role: 'lead', joined_at: nowIso }]
    for (const m of mutation.members ?? []) {
      if (m.member_ref === mutation.leadBotRef) continue
      if (!memberKindOf(snap, m.member_ref)) fail('not_found', `Member ${m.member_ref} not found.`)
      members.push({ member_ref: m.member_ref, kind: m.kind, role: 'member', joined_at: nowIso })
    }
    if (members.length > MOCK_TEAM_LIMITS.max_team_members) fail('team_member_limit', 'Too many team members.')
    const team: AgentTeamItem = {
      schema: 'assistant.agent_team.v1',
      team_ref: `team_${idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`,
      display_name: mutation.displayName.trim(),
      purpose: mutation.purpose?.trim() ?? '',
      state: 'active',
      goal_ref: mutation.goalRef,
      lead_bot_ref: mutation.leadBotRef,
      members,
      policy: {
        max_concurrent_runs: mutation.policy?.max_concurrent_runs ?? 2,
        approval_tier_ceiling: mutation.policy?.approval_tier_ceiling ?? 1,
        budget_units: mutation.policy?.budget_units ?? 20,
        escalation: mutation.policy?.escalation ?? 'ask_approval',
      },
      usage: { active_runs: 0, budget_used: 0 },
      revision: 1,
      created_at: nowIso,
      updated_at: nowIso,
    }
    ledger.teams.set(idempotencyKey, { digest, teamRef: team.team_ref })
    return { snapshot: { ...snap, agent_teams: [...snap.agent_teams, team] }, team }
  }

  const team = snap.agent_teams.find((t) => t.team_ref === mutation.teamRef)
  if (!team) fail('not_found', 'Agent team not found.')

  if (mutation.op === 'update') {
    if (mutation.expectedRevision !== team.revision) {
      fail('revision_conflict', `Team revision is ${team.revision}, expected ${mutation.expectedRevision}.`, 'refresh_snapshot')
    }
    const policy = { ...team.policy, ...mutation.patch.policy }
    if (policy.max_concurrent_runs < 1 || policy.budget_units < 1) fail('invalid_argument', 'Policy limits must be positive.')
    const { playbook_id, collaboration_mode, ...rest } = mutation.patch
    if (playbook_id && !MOCK_TEAM_PLAYBOOKS.some((p) => p.playbook_id === playbook_id)) fail('invalid_argument', 'Unknown playbook_id.')
    if (collaboration_mode !== undefined && !(TEAM_COLLABORATION_MODES as readonly string[]).includes(collaboration_mode)) {
      fail('invalid_argument', 'Unknown collaboration_mode.')
    }
    const next = touch({ ...team, ...rest, policy }, nowIso)
    if (playbook_id === '') delete next.playbook_id
    else if (playbook_id) next.playbook_id = playbook_id
    if (collaboration_mode) next.collaboration_mode = collaboration_mode
    return { snapshot: replaceTeam(snap, next), team: next }
  }

  if (mutation.op === 'add_member') {
    if (!memberKindOf(snap, mutation.memberRef)) fail('not_found', `Member ${mutation.memberRef} not found.`)
    const role = mutation.role ?? 'member'
    if (role === 'lead' && mutation.kind !== 'bot') fail('invalid_argument', 'Only a bot can lead a team.')
    const exists = team.members.some((m) => m.member_ref === mutation.memberRef)
    if (!exists && team.members.length >= MOCK_TEAM_LIMITS.max_team_members) {
      fail('team_member_limit', 'Team member limit reached.', 'remove_member')
    }
    let members = exists
      ? team.members.map((m) => (m.member_ref === mutation.memberRef ? { ...m, role } : m))
      : [...team.members, { member_ref: mutation.memberRef, kind: mutation.kind, role, joined_at: nowIso }]
    if (role === 'lead') {
      members = members.map((m) => (m.role === 'lead' && m.member_ref !== mutation.memberRef ? { ...m, role: 'member' } : m))
    }
    const next = touch({ ...team, members, lead_bot_ref: role === 'lead' ? mutation.memberRef : team.lead_bot_ref }, nowIso)
    return { snapshot: replaceTeam(snap, next), team: next }
  }

  if (mutation.op === 'remove_member') {
    if (mutation.memberRef === team.lead_bot_ref) fail('lead_required', 'Assign a new lead before removing the current one.')
    const next = touch({ ...team, members: team.members.filter((m) => m.member_ref !== mutation.memberRef) }, nowIso)
    return { snapshot: replaceTeam(snap, next), team: next }
  }

  if (mutation.op === 'pause' || mutation.op === 'resume') {
    const next = touch({ ...team, state: mutation.op === 'pause' ? 'paused' : 'active' }, nowIso)
    return { snapshot: replaceTeam(snap, next), team: next }
  }

  // dispatch
  const replayRef = ledger.runs.get(`dispatch:${team.team_ref}:${idempotencyKey}`)
  if (replayRef) return { snapshot: snap, team, runRef: replayRef, replayed: true }
  if (team.state !== 'active') fail('team_paused', 'Paused teams do not accept new dispatches.', 'resume_team')
  const ceiling = typeof team.policy.approval_tier_ceiling === 'number' ? team.policy.approval_tier_ceiling : 0
  if ((mutation.approvalTier ?? 0) > ceiling) fail('approval_tier_exceeded', 'Requested tier exceeds team ceiling.')
  assertTeamCanRun(team)
  const goalRef = mutation.goalRef ?? team.goal_ref ?? snap.goals[0]?.ref
  if (!goalRef) fail('not_found', 'Team has no goal to dispatch against.')
  const run: ProductRunItem = {
    ref: `run_team_${idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`,
    owner_ref: 'yeisme',
    goal_ref: goalRef,
    role: 'lead',
    status: 'accepted',
    trigger: 'team_dispatch',
    session_authority: 'personal_assistant_api_session',
    idempotency_key: idempotencyKey,
    summary: `${mutation.brief?.trim() || '编队派发'} · 已交给 lead ${team.lead_bot_ref}，等待 Hermes 接收（queued ≠ 完成）。`,
    revision: 1,
    correlation_id: `corr_${idempotencyKey.slice(-8)}`,
    team_ref: team.team_ref,
    depth: 0,
    spawned_by: 'team_dispatch',
    created_at: nowIso,
    updated_at: nowIso,
  }
  ledger.runs.set(`dispatch:${team.team_ref}:${idempotencyKey}`, run.ref)
  const nextTeam = { ...team, usage: { ...team.usage, budget_used: team.usage.budget_used + 1 }, updated_at: nowIso }
  const next = recomputeTeamUsage({ ...replaceTeam(snap, nextTeam), runs: [...snap.runs, run] })
  return { snapshot: next, team: next.agent_teams.find((t) => t.team_ref === team.team_ref), runRef: run.ref }
}

export function applyMockSpawnSubagent(
  snapshot: UiSnapshot,
  parentRunRef: string,
  brief: string | undefined,
  idempotencyKey: string,
  ledger: MockTeamLedger,
  writerKilled: boolean,
): { snapshot: UiSnapshot; runRef: string; replayed: boolean } {
  if (writerKilled) fail('writer_unavailable', 'Writer kill-switch is active; subagent spawn is blocked.', 'wait_for_writer')
  const replayRef = ledger.runs.get(`spawn:${parentRunRef}:${idempotencyKey}`)
  if (replayRef) return { snapshot, runRef: replayRef, replayed: true }
  const snap = recomputeTeamUsage(snapshot)
  const parent = snap.runs.find((r) => r.ref === parentRunRef)
  if (!parent) fail('not_found', 'Parent run not found.')
  const depth = (parent.depth ?? 0) + 1
  if (depth > MOCK_TEAM_LIMITS.max_subagent_depth) fail('subagent_depth_exceeded', 'Subagent depth limit reached.')
  if (!['accepted', 'running', 'waiting_approval'].includes(parent.status)) {
    fail('parent_run_not_active', 'Parent run is not active.')
  }
  const team = parent.team_ref ? snap.agent_teams.find((t) => t.team_ref === parent.team_ref) : undefined
  if (team) assertTeamCanRun(team)
  const nowIso = new Date().toISOString()
  const run: ProductRunItem = {
    ref: `run_sub_${idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`,
    owner_ref: parent.owner_ref,
    goal_ref: parent.goal_ref,
    role: 'researcher',
    status: 'accepted',
    trigger: 'subagent',
    session_authority: 'personal_assistant_api_session',
    idempotency_key: idempotencyKey,
    summary: `${brief?.trim() || '控制面派生 subagent'} · 父 Run ${parent.ref}。`,
    revision: 1,
    correlation_id: `corr_${idempotencyKey.slice(-8)}`,
    team_ref: parent.team_ref,
    parent_run_ref: parent.ref,
    depth,
    spawned_by: 'control_plane',
    created_at: nowIso,
    updated_at: nowIso,
  }
  ledger.runs.set(`spawn:${parentRunRef}:${idempotencyKey}`, run.ref)
  const teams = team
    ? snap.agent_teams.map((t) =>
        t.team_ref === team.team_ref ? { ...t, usage: { ...t.usage, budget_used: t.usage.budget_used + 1 } } : t,
      )
    : snap.agent_teams
  return { snapshot: recomputeTeamUsage({ ...snap, agent_teams: teams, runs: [...snap.runs, run] }), runRef: run.ref, replayed: false }
}

/** 停止只作用于产品自有、尚未终结的 Run；unknown 必须走对账，不能用停止代替。 */
export function applyMockStopRun(snapshot: UiSnapshot, runRef: string, writerKilled: boolean): UiSnapshot {
  if (writerKilled) fail('writer_unavailable', 'Writer kill-switch is active; stop is blocked.', 'wait_for_writer')
  const run = snapshot.runs.find((r) => r.ref === runRef)
  if (!run) fail('not_found', 'Run not found.')
  if (run.session_authority !== 'personal_assistant_api_session') fail('permission_denied', 'Run is owned by another session.')
  if (run.status === 'unknown' || run.status === 'reconcile_required') {
    fail('reconcile_required', 'Run outcome is unknown; reconcile instead of stopping.', 'reconcile')
  }
  if (!['accepted', 'running', 'waiting_approval'].includes(run.status)) fail('resource_terminal', 'Run is already terminal.')
  const nowIso = new Date().toISOString()
  return recomputeTeamUsage({
    ...snapshot,
    runs: snapshot.runs.map((r) =>
      r.ref === runRef
        ? { ...r, status: 'cancelled', revision: r.revision + 1, summary: '已由控制面停止（不代表 Goal 完成）。', updated_at: nowIso }
        : r,
    ),
  })
}

/** 种子：与后端 `seedWorkbenchStore` 的编队部分保持一致。 */
const STRESS_NAMES = ['晨星', '青柳', '墨砚', '松风', '白鹭', '赤狐', '琥珀', '远山', '流萤', '石楠', '海棠', '霜叶', '云雀', '银杏', '竹影', '雪松', '落樱', '星河', '秋水', '暮雨', '春泥', '寒梅', '夜航', '鸣蝉', '远帆', '青禾']
const STRESS_STATES: [string, string][] = [
  ['active_gateway', 'delivered'],
  ['idle', 'delivered'],
  ['active_gateway', 'delivered'],
  ['busy', 'delivered'],
  ['idle', 'queued'],
  ['active_gateway', 'delivered'],
  ['offline', 'delivered'],
  ['idle', 'unknown'],
]

/** 调度压测：在 ops 种子之上补足 30 个 Bot，分在两支编队与公共工位，另加几张任务台悬赏单。 */
function stressSeed(seed: ReturnType<typeof buildMockTeamSeed>): void {
  const at = '2026-11-08T02:05:00Z'
  STRESS_NAMES.forEach((name, i) => {
    const [live, delivery] = STRESS_STATES[i % STRESS_STATES.length]
    const ref = `bot_stress_${String(i + 1).padStart(2, '0')}`
    seed.bots.push({
      bot_ref: ref,
      display_name: `${name} Bot`,
      role_summary: `压测角色 ${i + 1}：模拟真实环境里的常驻 Bot。`,
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_stress_${i + 1}`,
      live_owner_state: live,
      delivery_state: delivery,
      status_note: delivery === 'unknown' ? '送达结果未知，需要对账。' : '压测数据。',
      updated_at: at,
    })
    const team = i % 3 === 0 ? seed.teams[0] : i % 3 === 1 ? seed.teams[1] : undefined
    if (team) (team.members as Record<string, unknown>[]).push({ member_ref: ref, kind: 'bot', role: 'member', joined_at: at })
  })
  for (let k = 0; k < 4; k++) {
    seed.runs.push({
      ref: `run_stress_board_${k + 1}`,
      owner_ref: 'yeisme',
      goal_ref: 'goal_weekly_ops_01',
      role: 'lead',
      status: k === 0 ? 'waiting_approval' : k === 3 ? 'failed' : 'running',
      trigger: 'manual',
      session_authority: 'personal_assistant_api_session',
      hermes_run_id: `hermes_run_stress_${k + 1}`,
      idempotency_key: `yeisme:stress:${k + 1}`,
      summary: ['等你批准：发布周报草稿', '抓取本周行业简报', '整理会议录音转写', '同步日历失败，等待重试'][k],
      revision: 1,
      correlation_id: `corr_stress_${k + 1}`,
      depth: 0,
      spawned_by: 'manual',
      created_at: at,
      updated_at: at,
    })
  }
}

export function buildMockTeamSeed(options: { opsHeavy: boolean; stress?: boolean }): {
  runs: Record<string, unknown>[]
  bots: Record<string, unknown>[]
  panes: Record<string, unknown>[]
  teams: Record<string, unknown>[]
} {
  const runs: Record<string, unknown>[] = [
    {
      ref: 'run_team_lead_04',
      owner_ref: 'yeisme',
      goal_ref: 'goal_pinax_review_02',
      role: 'lead',
      status: 'running',
      trigger: 'team_dispatch',
      session_authority: 'personal_assistant_api_session',
      hermes_run_id: 'hermes_run_9c04',
      idempotency_key: 'yeisme:team_research_cell:dispatch_04',
      summary: '研究小组 lead 正在拆分 Pinax 复核任务，已派生两个 researcher subagent。',
      revision: 2,
      correlation_id: 'corr_run_9c04',
      team_ref: 'team_research_cell',
      depth: 0,
      spawned_by: 'team_dispatch',
      created_at: '2026-11-08T01:58:00Z',
      updated_at: '2026-11-08T02:06:00Z',
    },
    {
      ref: 'run_sub_research_05',
      owner_ref: 'yeisme',
      goal_ref: 'goal_pinax_review_02',
      role: 'researcher',
      status: 'running',
      trigger: 'subagent',
      session_authority: 'personal_assistant_api_session',
      hermes_run_id: 'hermes_run_9c05',
      idempotency_key: 'yeisme:run_team_lead_04:subagent_05',
      summary: '核对 Pinax 笔记来源与引用一致性（第 3/5 组）。',
      revision: 3,
      correlation_id: 'corr_run_9c05',
      team_ref: 'team_research_cell',
      parent_run_ref: 'run_team_lead_04',
      depth: 1,
      spawned_by: 'control_plane',
      created_at: '2026-11-08T02:00:00Z',
      updated_at: '2026-11-08T02:08:00Z',
    },
    {
      ref: 'run_sub_research_06',
      owner_ref: 'yeisme',
      goal_ref: 'goal_pinax_review_02',
      role: 'researcher',
      status: 'waiting_approval',
      trigger: 'subagent',
      session_authority: 'personal_assistant_api_session',
      hermes_run_id: 'hermes_run_9c06',
      idempotency_key: 'yeisme:run_team_lead_04:subagent_06',
      summary: '需要 Tier 1 确认后才能读取受限归档目录。',
      revision: 2,
      correlation_id: 'corr_run_9c06',
      team_ref: 'team_research_cell',
      parent_run_ref: 'run_team_lead_04',
      depth: 1,
      spawned_by: 'control_plane',
      created_at: '2026-11-08T02:01:00Z',
      updated_at: '2026-11-08T02:05:00Z',
    },
  ]
  if (options.opsHeavy) {
    runs.push({
      ref: 'run_steward_07',
      owner_ref: 'yeisme',
      goal_ref: 'goal_weekly_ops_01',
      role: 'lead',
      status: 'running',
      trigger: 'team_dispatch',
      session_authority: 'personal_assistant_api_session',
      hermes_run_id: 'hermes_run_9c07',
      idempotency_key: 'yeisme:team_daily_steward:dispatch_07',
      summary: '日常管家正在整理本周纪要并核对待办到期时间。',
      revision: 1,
      correlation_id: 'corr_run_9c07',
      team_ref: 'team_daily_steward',
      depth: 0,
      spawned_by: 'team_dispatch',
      created_at: '2026-11-08T02:03:00Z',
      updated_at: '2026-11-08T02:07:00Z',
    })
  }
  const bots: Record<string, unknown>[] = [
    {
      bot_ref: 'bot_research_lead',
      display_name: '研究小组 Lead Bot',
      role_summary: '研究小组 lead，负责拆分复核任务并汇总 subagent 结果。',
      authority: 'product_run_facade',
      canonical_chat_ref: 'chat_canonical_research_04',
      live_owner_state: 'active_gateway',
      delivery_state: 'delivered',
      last_delivery_ref: 'dlv_01HPA_9c04',
      status_note: '已接收编队派发；delivered 只表示送达，不代表复核完成。',
      updated_at: '2026-11-08T02:06:00Z',
    },
  ]
  const panes: Record<string, unknown>[] = [
    {
      pane_ref: 'pane_pa_research_03',
      terminal_id: 'term_pa_research_03',
      workspace_ref: 'ws_personal_assistant',
      agent_ref: 'agent_pa_researcher_b',
      agent_session_ref: 'sess_herdr_03',
      state: 'blocked',
      state_seq: 27,
      source: 'personal-assistant',
      resume_capability: 'available',
      controller_owner: 'none',
      events_lost: false,
      last_seen_at: '2026-11-08T02:04:00Z',
    },
  ]
  const teams: Record<string, unknown>[] = [
    {
      schema: 'assistant.agent_team.v1',
      team_ref: 'team_daily_steward',
      display_name: '日常管家',
      purpose: '每日事务整理、纪要归档与承诺到期提醒。',
      state: 'active',
      goal_ref: 'goal_weekly_ops_01',
      lead_bot_ref: 'bot_hermes_steward',
      members: [
        { member_ref: 'bot_hermes_steward', kind: 'bot', role: 'lead', joined_at: '2026-11-01T08:00:00Z' },
        { member_ref: 'bot_pinax_archivist', kind: 'bot', role: 'member', joined_at: '2026-11-01T08:00:00Z' },
        { member_ref: 'pane_pa_lead_01', kind: 'herdr_agent', role: 'reviewer', joined_at: '2026-11-03T09:30:00Z' },
      ],
      policy: { max_concurrent_runs: 2, approval_tier_ceiling: 1, budget_units: 20, escalation: 'ask_approval' },
      usage: { active_runs: 0, budget_used: options.opsHeavy ? 18 : 6 },
      revision: 4,
      created_at: '2026-11-01T08:00:00Z',
      updated_at: '2026-11-07T21:10:00Z',
    },
    {
      schema: 'assistant.agent_team.v1',
      team_ref: 'team_research_cell',
      display_name: '研究小组',
      purpose: 'Pinax 来源复核：lead 拆分任务，researcher subagent 并行核对。',
      state: 'active',
      goal_ref: 'goal_pinax_review_02',
      lead_bot_ref: 'bot_research_lead',
      members: [
        { member_ref: 'bot_research_lead', kind: 'bot', role: 'lead', joined_at: '2026-11-05T10:00:00Z' },
        { member_ref: 'pane_pa_research_02', kind: 'herdr_agent', role: 'member', joined_at: '2026-11-05T10:00:00Z' },
        { member_ref: 'pane_pa_research_03', kind: 'herdr_agent', role: 'member', joined_at: '2026-11-05T10:05:00Z' },
      ],
      policy: { max_concurrent_runs: 3, approval_tier_ceiling: 1, budget_units: 12, escalation: 'notify' },
      usage: { active_runs: 3, budget_used: 10 },
      revision: 7,
      created_at: '2026-11-05T10:00:00Z',
      updated_at: '2026-11-08T02:00:00Z',
    },
  ]
  const dramaRun = (ref: string, role: string, status: string, summary: string, at: string, extra: Record<string, unknown> = {}) => ({
    ref,
    owner_ref: 'yeisme',
    goal_ref: 'goal_drama_ep4',
    role,
    status,
    trigger: 'team_dispatch',
    session_authority: 'personal_assistant_api_session',
    hermes_run_id: `hermes_${ref}`,
    idempotency_key: `yeisme:team_drama_studio:${ref}`,
    summary,
    revision: 2,
    correlation_id: `corr_${ref}`,
    team_ref: 'team_drama_studio',
    depth: extra.parent_run_ref ? 1 : 0,
    spawned_by: extra.parent_run_ref ? 'control_plane' : 'team_dispatch',
    created_at: at,
    updated_at: at,
    ...extra,
  })
  runs.push(
    dramaRun('run_drama_lead_01', 'lead', 'running', 'Q4 产品发布：同步推进发布说明、客户案例与上线核对。', '2026-11-08T01:40:00Z'),
    dramaRun('run_drama_board_02', 'writer', 'running', '发布说明 v3：已完成 17/24 项功能变更整理。', '2026-11-08T01:45:00Z', { parent_run_ref: 'run_drama_lead_01' }),
    dramaRun('run_drama_voice_03', 'producer', 'waiting_approval', '外发公告草稿：等待确认发布渠道与时间窗。', '2026-11-08T01:50:00Z', { parent_run_ref: 'run_drama_lead_01' }),
    dramaRun('run_drama_cut_04', 'producer', 'queued', '演示视频导出排队中：等待文案与审核完成。', '2026-11-08T01:55:00Z', { parent_run_ref: 'run_drama_lead_01' }),
    dramaRun('run_drama_cover_05', 'writer', 'completed', '产品发布头图与摘要备选已生成（3 组）。', '2026-11-08T01:20:00Z', { parent_run_ref: 'run_drama_lead_01' }),
  )
  bots.push(
    {
      bot_ref: 'bot_drama_writer',
      display_name: '内容与文档助手',
      role_summary: '文档与文案协作：整理变更日志、撰写发布说明与客户沟通稿。',
      authority: 'product_run_facade',
      canonical_chat_ref: 'chat_canonical_drama_05',
      live_owner_state: 'active_gateway',
      delivery_state: 'delivered',
      last_delivery_ref: 'dlv_01HPA_d501',
      status_note: '正在整理 Q4 发布说明。',
      updated_at: '2026-11-08T02:05:00Z',
    },
    {
      bot_ref: 'bot_media_producer',
      display_name: '发布与交付助手',
      role_summary: '交付编排：汇总发布清单、演示资产打包与多渠道同步。',
      authority: 'product_run_facade',
      canonical_chat_ref: 'chat_canonical_media_06',
      live_owner_state: 'idle',
      delivery_state: 'queued',
      last_delivery_ref: 'dlv_01HPA_d602',
      status_note: '等你确认外发公告后继续。',
      updated_at: '2026-11-08T02:03:00Z',
    },
  )
  teams.push({
    schema: 'assistant.agent_team.v1',
    team_ref: 'team_drama_studio',
    display_name: '产品发布编队',
    purpose: '短剧制作流水线：编剧 → 分镜 → 配音 → 剪辑，多路并行。',
    state: 'active',
    goal_ref: 'goal_drama_ep4',
    lead_bot_ref: 'bot_drama_writer',
    members: [
      { member_ref: 'bot_drama_writer', kind: 'bot', role: 'lead', joined_at: '2026-11-06T09:00:00Z' },
      { member_ref: 'bot_media_producer', kind: 'bot', role: 'member', joined_at: '2026-11-06T09:00:00Z' },
      { member_ref: 'bot_pinax_archivist', kind: 'bot', role: 'reviewer', joined_at: '2026-11-06T09:10:00Z' },
    ],
    policy: { max_concurrent_runs: 3, approval_tier_ceiling: 1, budget_units: 30, escalation: 'ask_approval' },
    usage: { active_runs: 2, budget_used: 14 },
    revision: 5,
    created_at: '2026-11-06T09:00:00Z',
    updated_at: '2026-11-08T02:05:00Z',
  })
  const seed = { runs, bots, panes, teams }
  if (options.stress) stressSeed(seed)
  return seed
}

/**
 * Mock 墙面心跳：每次推进一个 Herdr seq 或 Run 摘要，生成合法的增量事件。
 * 只改内存快照；同一 tick 序号得到同一结果，便于测试复现。
 */
export function createMockAmbientEvent(snapshot: UiSnapshot, tick: number): { event: AssistantEvent; snapshot: UiSnapshot } | null {
  const nowIso = new Date().toISOString()
  const workingPanes = snapshot.herdr_panes.filter((p) => p.state === 'working' || p.state === 'idle')
  const activeRuns = snapshot.runs.filter((r) => r.status === 'running')
  if (tick % 2 === 0 && workingPanes.length > 0) {
    const pane = workingPanes[(tick / 2) % workingPanes.length] as HerdrAgentProjectionItem
    const nextState = pane.state === 'working' ? 'idle' : 'working'
    const seq = pane.state_seq + 1
    return {
      snapshot: {
        ...snapshot,
        herdr_panes: snapshot.herdr_panes.map((p) =>
          p.pane_ref === pane.pane_ref ? { ...p, state: nextState, state_seq: seq, last_seen_at: nowIso } : p,
        ),
      },
      event: {
        schema: 'assistant.event.v1',
        event_id: `evt_mock_tick_${tick}_${pane.pane_ref}`,
        aggregate_ref: pane.pane_ref,
        aggregate_revision: seq,
        event_type: 'herdr.state_changed',
        source: 'herdr',
        occurred_at: nowIso,
        correlation: { pane_ref: pane.pane_ref },
        data: { state: nextState, state_seq: seq },
      },
    }
  }
  if (activeRuns.length === 0) return null
  const run = activeRuns[tick % activeRuns.length] as ProductRunItem
  const step = (tick % 5) + 1
  const summary = `${run.summary?.replace(/（进度 \d\/5）$/, '') ?? '运行中'}（进度 ${step}/5）`
  const revision = run.revision + 1
  return {
    snapshot: {
      ...snapshot,
      runs: snapshot.runs.map((r) => (r.ref === run.ref ? { ...r, summary, revision, updated_at: nowIso } : r)),
    },
    event: {
      schema: 'assistant.event.v1',
      event_id: `evt_mock_tick_${tick}_${run.ref}`,
      aggregate_ref: run.ref,
      aggregate_revision: revision,
      event_type: 'run.status_changed',
      source: 'product',
      occurred_at: nowIso,
      correlation: {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      },
      data: { status: run.status, summary },
    },
  }
}

/**
 * 内容工作室节拍：按固定剧本推进短剧工作室的检索 / 推理 / 写作 / 交接 / 子任务合流，
 * 驱动驾驶舱的语义微交互。只发元数据事件，快照只更新 updated_at；同一 tick 得到同一结果。
 */
const STUDIO_SCRIPT: ReadonlyArray<{ type: string; run: string; data: Record<string, unknown> }> = [
  { type: 'run.step_started', run: 'run_drama_board_02', data: { kind: 'search', title: '检索参考镜头与转场' } },
  { type: 'run.step_finished', run: 'run_drama_board_02', data: { kind: 'search', status: 'done', title: '检索参考镜头与转场' } },
  { type: 'run.step_started', run: 'run_drama_lead_01', data: { kind: 'think', title: '推敲第 4 集节奏与反转位置' } },
  { type: 'run.handoff_created', run: 'run_drama_lead_01', data: { to_role: '剪辑', to_run_ref: 'run_drama_cut_04' } },
  { type: 'run.step_started', run: 'run_drama_board_02', data: { kind: 'write', title: '写分镜 18/24' } },
  { type: 'artifact.created', run: 'run_drama_board_02', data: { title: '分镜脚本 v3 · 18 镜' } },
  { type: 'run.step_finished', run: 'run_drama_board_02', data: { kind: 'write', status: 'done', title: '写分镜 18/24' } },
  { type: 'run.subagent_spawned', run: 'run_drama_lead_01', data: { child_run_ref: 'run_drama_cover_05', child_status: 'running' } },
  { type: 'run.step_started', run: 'run_drama_cover_05', data: { kind: 'tool_call', title: '生成封面备选' } },
  { type: 'run.subagent_settled', run: 'run_drama_lead_01', data: { child_run_ref: 'run_drama_cover_05', child_status: 'completed' } },
]

export function createMockStudioEvent(snapshot: UiSnapshot, tick: number): { event: AssistantEvent; snapshot: UiSnapshot } | null {
  const beat = STUDIO_SCRIPT[tick % STUDIO_SCRIPT.length]!
  const run = snapshot.runs.find((r) => r.ref === beat.run)
  if (!run) return null
  const nowIso = new Date().toISOString()
  const round = Math.floor(tick / STUDIO_SCRIPT.length)
  // 同一轮里开始与结束配对同一个 step_ref
  const stepIndex = STUDIO_SCRIPT.slice(0, (tick % STUDIO_SCRIPT.length) + 1).filter((b) => b.run === beat.run && b.type === 'run.step_started').length
  const data: Record<string, unknown> = { ...beat.data }
  if (beat.type.startsWith('run.step_')) data.step_ref = `step_${beat.run}_${round}_${stepIndex}`
  if (beat.type === 'artifact.created') data.artifact_ref = `art_studio_${round}_${tick}`
  if (beat.type === 'run.handoff_created') data.handoff_ref = `hof_studio_${round}_${tick}`
  return {
    snapshot: { ...snapshot, runs: snapshot.runs.map((r) => (r.ref === run.ref ? { ...r, updated_at: nowIso } : r)) },
    event: {
      schema: 'assistant.event.v1',
      event_id: `evt_mock_studio_${tick}`,
      aggregate_ref: beat.type === 'artifact.created' ? String(data.artifact_ref) : run.ref,
      aggregate_revision: run.revision,
      event_type: beat.type,
      source: beat.type.startsWith('run.step_') ? 'hermes' : 'product',
      occurred_at: nowIso,
      correlation: {
        run_ref: run.ref,
        goal_ref: run.goal_ref,
        ...(run.team_ref ? { team_ref: run.team_ref } : {}),
        ...(run.parent_run_ref ? { parent_run_ref: run.parent_run_ref } : {}),
      },
      data,
    },
  }
}
