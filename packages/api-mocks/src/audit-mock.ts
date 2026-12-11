import {
  type AuditEntry,
  type AuditPage,
  type AuditQuery,
  type DecisionKind,
  type ProductRunItem,
  type ProposalItem,
  type RunApprovalItem,
  type RunDispatcher,
  type RuntimeKind,
  type UiSnapshot,
  normalizeAuditEntry,
  normalizeProposal,
  normalizeRunApproval,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'

/**
 * Mock 的决策项 / 审计账本（assistant.agents_audit.v1）。
 * 不变量：只有 pending 能决策；驳回必须有理由；unknown 只能对账；决策只改决策项本身，不推导 Run 或 Goal 完成。
 */

const T = (m: string) => `2026-11-09T${m}:00Z`

function fail(code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({ code: code as never, message, retryable: false, recovery, correlation_id: `corr_mock_${code}` })
}

const SEED_PROPOSALS: Record<string, unknown>[] = [
  {
    proposal_ref: 'prop_sync_strategy_01',
    title: '评审纪要同步：增量还是全量重建？',
    summary: '研究小组 Lead 比较了两种同步方式。增量更快但要维护游标；全量重建简单但每次要 8 分钟。',
    proposer: { kind: 'bot', ref: 'bot_research_lead' },
    run_ref: 'run_team_lead_04',
    bot_ref: 'bot_research_lead',
    team_ref: 'team_research_cell',
    options: [
      { option_id: 'incremental', label: '增量同步', detail: '按 updated_at 游标拉取变更，失败时回退全量。', risk_tier: 'medium', recommended: true, impact: { files: ['src/sync/pinax.ts', 'src/sync/cursor.ts'], external_writes: [], summary: '改 2 个文件' } },
      { option_id: 'rebuild', label: '每次全量重建', detail: '实现简单，耗时更长。', risk_tier: 'low', impact: { files: ['src/sync/pinax.ts'], external_writes: [] } },
    ],
    status: 'pending',
    expires_at: T('12:00'),
    revision: 1,
    created_at: T('01:40'),
    updated_at: T('01:40'),
  },
  {
    proposal_ref: 'prop_notify_team_02',
    title: '周报写完后，是否发到飞书群？',
    summary: '值班管家写完了周报草稿，想把摘要发到「周会」群。这是一次对外写入。',
    proposer: { kind: 'agent', ref: 'run_steward_07' },
    run_ref: 'run_steward_07',
    bot_ref: 'bot_hermes_steward',
    team_ref: 'team_daily_steward',
    options: [
      { option_id: 'send', label: '发到群里', risk_tier: 'high', impact: { files: [], external_writes: ['向飞书「周会」群发 1 条消息'] } },
      { option_id: 'draft_only', label: '只存草稿', risk_tier: 'low', recommended: true, impact: { files: [], external_writes: [] } },
    ],
    status: 'pending',
    revision: 1,
    created_at: T('02:05'),
    updated_at: T('02:05'),
  },
  {
    proposal_ref: 'prop_cache_unknown_03',
    title: '清理过期缓存目录',
    summary: '上一次决策提交后连接中断，控制面不确定是否已执行。',
    proposer: { kind: 'agent', ref: 'run_sub_research_06' },
    run_ref: 'run_sub_research_06',
    options: [{ option_id: 'clean', label: '清理', risk_tier: 'medium', impact: { files: ['temp/cache/'], external_writes: [] } }],
    status: 'reconcile_required',
    revision: 2,
    created_at: T('00:50'),
    updated_at: T('01:10'),
  },
  {
    proposal_ref: 'prop_branch_name_04',
    title: '新分支命名',
    summary: '实现者想用 feature/pinax-review-sync 作为工作分支。',
    proposer: { kind: 'agent', ref: 'run_sub_research_05' },
    run_ref: 'run_sub_research_05',
    bot_ref: 'bot_research_lead',
    options: [{ option_id: 'ok', label: '就用这个', risk_tier: 'low', impact: { files: [], external_writes: [] } }],
    status: 'accepted',
    decision: { kind: 'accept', option_id: 'ok', decided_by: 'yeisme', decided_at: T('00:30') },
    revision: 2,
    created_at: T('00:20'),
    updated_at: T('00:30'),
  },
]

const SEED_APPROVALS: Record<string, unknown>[] = [
  { approval_ref: 'appr_sub_research_06', run_ref: 'run_sub_research_06', parent_run_ref: 'run_team_lead_04', team_ref: 'team_research_cell', subagent_label: '研究员 · 资料核对', status: 'pending', revision: 1, created_at: T('01:20'), updated_at: T('01:20') },
]

/** 内容工作室场景：配音子任务等你确认角色音色（驾驶舱中央审批卡的演示数据） */
export const STUDIO_SEED_APPROVALS: Record<string, unknown>[] = [
  { approval_ref: 'appr_drama_voice_03', run_ref: 'run_drama_voice_03', parent_run_ref: 'run_drama_lead_01', team_ref: 'team_drama_studio', subagent_label: '制作助手 · 角色音色', status: 'pending', revision: 1, created_at: T('01:50'), updated_at: T('01:50') },
]

type Seed = Omit<AuditEntry, 'schema' | 'entry_ref' | 'seq'>
const SEED_AUDIT: Seed[] = [
  { occurred_at: T('00:20'), actor: { kind: 'agent', ref: 'run_sub_research_05', label: '研究员' }, event_type: 'proposal.created', aggregate_kind: 'proposal', aggregate_ref: 'prop_branch_name_04', summary: '提出方案「新分支命名」', outcome: 'ok', detail: { options: 1 } },
  { occurred_at: T('00:30'), actor: { kind: 'user', ref: 'yeisme', label: '你' }, event_type: 'proposal.decided', aggregate_kind: 'proposal', aggregate_ref: 'prop_branch_name_04', summary: '采纳「就用这个」', outcome: 'ok', detail: { decision: 'accept', option_id: 'ok' } },
  { occurred_at: T('01:00'), actor: { kind: 'bot', ref: 'bot_research_lead', label: '研究小组 Lead' }, event_type: 'run.spawned', aggregate_kind: 'run', aggregate_ref: 'run_sub_research_06', summary: '派出子 Agent「资料核对」', outcome: 'ok', detail: { parent_run_ref: 'run_team_lead_04', runtime_kind: 'codex' } },
  { occurred_at: T('01:10'), actor: { kind: 'system', label: '控制面' }, event_type: 'proposal.reconcile_required', aggregate_kind: 'proposal', aggregate_ref: 'prop_cache_unknown_03', summary: '决策提交后连接中断，结果未知', outcome: 'unknown', detail: { last_attempt: T('01:09') } },
  { occurred_at: T('01:20'), actor: { kind: 'agent', ref: 'run_sub_research_06', label: '研究员' }, event_type: 'run.approval_requested', aggregate_kind: 'run', aggregate_ref: 'run_sub_research_06', summary: '请求批准：写入共享资料目录', outcome: 'ok', detail: { approval_ref: 'appr_sub_research_06' } },
  { occurred_at: T('01:40'), actor: { kind: 'bot', ref: 'bot_research_lead', label: '研究小组 Lead' }, event_type: 'proposal.created', aggregate_kind: 'proposal', aggregate_ref: 'prop_sync_strategy_01', summary: '提出方案「评审纪要同步：增量还是全量重建？」', outcome: 'ok', detail: { options: 2 } },
  { occurred_at: T('01:55'), actor: { kind: 'bot', ref: 'bot_hermes_steward', label: '值班管家' }, event_type: 'connector.send_denied', aggregate_kind: 'connector', aggregate_ref: 'cn_fake_feishu', summary: '对外发送被拦下：需要你决定', outcome: 'denied', detail: { token: '[redacted]', chat: '周会' } },
  { occurred_at: T('02:05'), actor: { kind: 'agent', ref: 'run_steward_07', label: '值班管家 · 周报' }, event_type: 'proposal.created', aggregate_kind: 'proposal', aggregate_ref: 'prop_notify_team_02', summary: '提出方案「周报写完后，是否发到飞书群？」', outcome: 'ok', detail: { options: 2, external_writes: 1 } },
  { occurred_at: T('02:10'), actor: { kind: 'user', ref: 'yeisme', label: '你' }, event_type: 'todo.dispatched', aggregate_kind: 'todo', aggregate_ref: 'todo_weekly_brief', summary: '把待办「整理本周运行复盘周报」派给值班管家', outcome: 'ok', detail: { bot_ref: 'bot_hermes_steward' } },
]

const RUNTIME_OF: Record<string, RuntimeKind> = { rt_fake: 'fake', rt_codex: 'codex', rt_claude_code: 'claude_code', rt_herdr: 'herdr_core' }
/** 种子 Run 的运行时：让 Agent 行看起来像真实的 Codex / Claude Code 子代理 */
const SEED_RUNTIME: Record<string, string> = {
  run_team_lead_04: 'rt_herdr',
  run_sub_research_05: 'rt_codex',
  run_sub_research_06: 'rt_claude_code',
  run_steward_07: 'rt_codex',
}

export class MockAuditLedger {
  private proposals = new Map<string, ProposalItem>()
  private approvals = new Map<string, RunApprovalItem>()
  private audit: AuditEntry[] = []
  private keys = new Map<string, { digest: string; proposal: ProposalItem }>()
  private seq = 0

  constructor(
    readonly features: { proposals: boolean; audit: boolean; attribution: boolean },
    seeded: boolean,
    extraApprovals: readonly Record<string, unknown>[] = [],
  ) {
    if (!seeded) return
    if (features.proposals) {
      for (const raw of SEED_PROPOSALS) {
        const p = normalizeProposal(raw)
        if (p) this.proposals.set(p.proposal_ref, p)
      }
      for (const raw of [...SEED_APPROVALS, ...extraApprovals]) {
        const a = normalizeRunApproval(raw)
        if (a) this.approvals.set(a.approval_ref, a)
      }
    }
    for (const s of SEED_AUDIT) this.push(s)
  }

  size(): number {
    return this.audit.length
  }

  private push(s: Seed) {
    const seq = ++this.seq
    const e = normalizeAuditEntry({ ...s, entry_ref: `aud_${seq.toString().padStart(5, '0')}`, seq })
    if (e) this.audit.push(e)
  }

  record(s: Omit<Seed, 'occurred_at'> & { occurred_at?: string }) {
    this.push({ ...s, occurred_at: s.occurred_at ?? new Date().toISOString() })
  }

  /** 快照装饰：Run 归属、approvals[]、proposals[]（只挂未决与最近 20 条已决） */
  decorate(snapshot: UiSnapshot): UiSnapshot {
    const runs = this.features.attribution ? snapshot.runs.map((r) => attribute(r, snapshot)) : snapshot.runs
    if (!this.features.proposals) return { ...snapshot, runs, approvals: [], proposals: [] }
    const all = [...this.proposals.values()]
    const open = all.filter((p) => p.status === 'pending' || p.status === 'unknown')
    const closed = all.filter((p) => !open.includes(p)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 20)
    return {
      ...snapshot,
      runs,
      approvals: [...this.approvals.values()].filter((a) => a.status === 'pending' || a.status === 'unknown'),
      proposals: [...open, ...closed].map((p) => structuredClone(p)),
    }
  }

  listProposals(status?: string): ProposalItem[] {
    if (!this.features.proposals) fail('capability_missing', 'Capability proposals is not declared.')
    return [...this.proposals.values()].filter((p) => !status || p.status === status).map((p) => structuredClone(p))
  }

  decide(input: { proposalRef: string; kind: DecisionKind; optionId?: string; reason?: string; expectedRevision: number; idempotencyKey: string }): { proposal: ProposalItem; replayed: boolean } {
    if (!this.features.proposals) fail('capability_missing', 'Capability proposals is not declared.')
    const digest = JSON.stringify([input.proposalRef, input.kind, input.optionId ?? '', input.reason ?? ''])
    const prev = this.keys.get(input.idempotencyKey)
    if (prev) {
      if (prev.digest !== digest) fail('idempotency_conflict', 'Idempotency-Key was used with a different payload.')
      return { proposal: structuredClone(prev.proposal), replayed: true }
    }
    const p = this.proposals.get(input.proposalRef)
    if (!p) fail('not_found', 'Proposal not found.', 'inspect_status')
    if (p.status === 'unknown') fail('reconcile_required', 'Proposal state is unknown; reconcile first.', 'reconcile')
    if (p.status !== 'pending') fail('invalid_transition', `Proposal is already ${p.status}.`)
    if (p.revision !== input.expectedRevision) fail('revision_conflict', 'Proposal changed since you loaded it.', 'fetch_latest_and_repreview')
    const reason = input.reason?.trim()
    if (input.kind === 'accept' && !p.options.some((o) => o.option_id === input.optionId)) fail('invalid_argument', 'option_id must be one of the proposal options.')
    if ((input.kind === 'reject' || input.kind === 'request_revision') && !reason) fail('invalid_argument', 'A reason is required to reject or request revision.')
    if (reason && reason.length > 1000) fail('invalid_argument', 'Reason is too long.')
    const now = new Date().toISOString()
    const status = input.kind === 'accept' ? 'accepted' : input.kind === 'reject' ? 'rejected' : 'revision_requested'
    const next: ProposalItem = {
      ...p,
      status,
      raw_status: status,
      decision: { kind: input.kind, option_id: input.kind === 'accept' ? input.optionId : undefined, reason, decided_by: 'yeisme', decided_at: now },
      revision: p.revision + 1,
      updated_at: now,
    }
    this.proposals.set(p.proposal_ref, next)
    this.keys.set(input.idempotencyKey, { digest, proposal: next })
    const label = input.kind === 'accept' ? `采纳「${p.options.find((o) => o.option_id === input.optionId)?.label ?? input.optionId}」` : input.kind === 'reject' ? '驳回' : '要求修改'
    this.record({ actor: { kind: 'user', ref: 'yeisme', label: '你' }, event_type: 'proposal.decided', aggregate_kind: 'proposal', aggregate_ref: p.proposal_ref, summary: `${label}：${p.title}`, outcome: 'ok', detail: { decision: input.kind, ...(input.optionId ? { option_id: input.optionId } : {}), ...(reason ? { reason } : {}) } })
    return { proposal: structuredClone(next), replayed: false }
  }

  decideApproval(input: { approvalRef: string; decision: 'approve' | 'deny'; feedback?: string }): RunApprovalItem {
    if (!this.features.proposals) fail('capability_missing', 'Capability proposals is not declared.')
    const a = this.approvals.get(input.approvalRef)
    if (!a) fail('not_found', 'Approval not found.', 'inspect_status')
    if (a.status === 'unknown') fail('reconcile_required', 'Approval state is unknown; reconcile first.', 'reconcile')
    if (a.status !== 'pending') fail('invalid_transition', `Approval is already ${a.status}.`)
    if (input.decision === 'deny' && !input.feedback?.trim()) fail('invalid_argument', 'A reason is required to deny.')
    const now = new Date().toISOString()
    const next: RunApprovalItem = { ...a, status: input.decision === 'approve' ? 'approved' : 'denied', feedback: input.feedback?.trim() || undefined, revision: a.revision + 1, updated_at: now }
    this.approvals.set(a.approval_ref, next)
    this.record({ actor: { kind: 'user', ref: 'yeisme', label: '你' }, event_type: 'run.approval_decided', aggregate_kind: 'run', aggregate_ref: a.run_ref, summary: `${input.decision === 'approve' ? '批准' : '拒绝'}：${a.subagent_label ?? a.run_ref}`, outcome: 'ok', detail: { approval_ref: a.approval_ref, decision: input.decision } })
    return { ...next }
  }

  query(q: AuditQuery): AuditPage {
    if (!this.features.audit) fail('capability_missing', 'Capability audit_log is not declared.')
    const limit = Math.max(1, Math.min(200, q.limit ?? 50))
    const before = q.cursor ? Number(q.cursor) : Number.POSITIVE_INFINITY
    const rows = [...this.audit]
      .sort((a, b) => b.seq - a.seq)
      .filter((e) => e.seq < before)
      .filter((e) => !q.actor || e.actor.kind === q.actor)
      .filter((e) => !q.actor_ref || e.actor.ref === q.actor_ref)
      .filter((e) => !q.aggregate || e.aggregate_kind === q.aggregate)
      .filter((e) => !q.type || e.event_type === q.type || e.event_type.startsWith(`${q.type}.`))
      .filter((e) => !q.since || e.occurred_at >= q.since)
      .filter((e) => !q.until || e.occurred_at <= q.until)
    const page = rows.slice(0, limit)
    return { entries: page.map((e) => structuredClone(e)), next_cursor: rows.length > limit ? String(page[page.length - 1]!.seq) : undefined }
  }
}

/** 与后端规则一致：编队派发 = team；待办派发 = todo；子代理 = 父 Run 的 Bot（没有则父 Run 的编队）；其它按 trigger */
function attribute(run: ProductRunItem, snap: UiSnapshot): ProductRunItem {
  const runtimeRef = run.runtime_ref ?? SEED_RUNTIME[run.ref] ?? (run.bot_ref ? snap.bots.find((b) => b.bot_ref === run.bot_ref)?.runtime_ref : undefined)
  const team = run.team_ref ? snap.agent_teams.find((t) => t.team_ref === run.team_ref) : undefined
  const botRef = run.bot_ref ?? (run.role === 'lead' && team ? team.lead_bot_ref : undefined)
  let by: RunDispatcher | undefined = run.dispatched_by
  if (!by) {
    const parent = run.parent_run_ref ? snap.runs.find((r) => r.ref === run.parent_run_ref) : undefined
    if (run.spawned_by === 'todo_dispatch') {
      const todo = snap.todos.find((t) => t.run_ref === run.ref)
      by = { kind: 'todo', ...(todo ? { ref: todo.todo_ref } : {}) }
    } else if (parent) {
      const parentBot = parent.bot_ref ?? (parent.role === 'lead' && parent.team_ref ? snap.agent_teams.find((t) => t.team_ref === parent.team_ref)?.lead_bot_ref : undefined)
      by = parentBot ? { kind: 'bot', ref: parentBot } : parent.team_ref ? { kind: 'team', ref: parent.team_ref } : undefined
    } else if (run.spawned_by === 'team_dispatch' && run.team_ref) {
      by = { kind: 'team', ref: run.team_ref }
    } else if (run.trigger === 'user' || run.trigger === 'quick_intent') {
      by = { kind: 'user' }
    } else if (run.trigger === 'schedule') {
      by = { kind: 'schedule' }
    }
  }
  return {
    ...run,
    ...(botRef ? { bot_ref: botRef } : {}),
    ...(runtimeRef ? { runtime_ref: runtimeRef, runtime_kind: RUNTIME_OF[runtimeRef] ?? 'unsupported' } : {}),
    ...(by ? { dispatched_by: by } : {}),
  }
}
