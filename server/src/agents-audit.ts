import { redactAuditDetail } from './audit/export.js';
/**
 * assistant.agents_audit.v1: Run attribution, Proposals, Audit projection.
 */
import { ControlPlaneApiError } from './errors.js';

export type ProposalRiskTier = 'low' | 'medium' | 'high';
export type ProposalStatus = 'pending' | 'accepted' | 'rejected' | 'revision_requested' | 'expired' | 'reconcile_required';
export type ProposalDecisionKind = 'accept' | 'reject' | 'request_revision';

export interface ProposalImpact {
  files: string[];
  external_writes: string[];
  summary?: string;
}

export interface ProposalOption {
  option_id: string;
  label: string;
  detail?: string;
  risk_tier: ProposalRiskTier;
  impact: ProposalImpact;
  recommended?: boolean;
}

export interface ProposalDecision {
  kind: ProposalDecisionKind;
  option_id?: string;
  reason?: string;
  decided_by: string;
  decided_at: string;
}

export interface ProposalRecord {
  schema: 'assistant.proposal.v1';
  proposal_ref: string;
  owner_ref: string;
  title: string;
  summary: string;
  proposer: { kind: 'bot' | 'agent' | 'system'; ref?: string };
  run_ref?: string;
  bot_ref?: string;
  team_ref?: string;
  options: ProposalOption[];
  status: ProposalStatus;
  decision?: ProposalDecision;
  expires_at?: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export type ProposalItemView = Omit<ProposalRecord, 'owner_ref'>;

export interface ProposalCreateInput {
  proposal_ref?: string;
  title: string;
  summary: string;
  proposer: { kind: 'bot' | 'agent' | 'system'; ref?: string };
  run_ref?: string;
  bot_ref?: string;
  team_ref?: string;
  options: Array<{
    option_id: string;
    label: string;
    detail?: string;
    risk_tier?: ProposalRiskTier;
    recommended?: boolean;
    impact?: { files?: string[]; external_writes?: string[]; summary?: string };
  }>;
  expires_at?: string;
}

export interface AuditEntryView {
  schema: 'assistant.audit_entry.v1';
  entry_ref: string;
  seq: number;
  occurred_at: string;
  actor: { kind: 'user' | 'bot' | 'agent' | 'system'; ref?: string; label?: string };
  event_type: string;
  aggregate_kind: string;
  aggregate_ref: string;
  summary: string;
  outcome: 'ok' | 'denied' | 'failed' | 'unknown';
  detail: Record<string, unknown>;
  correlation_id?: string;
}

export interface AuditQuery {
  cursor?: string;
  actor?: string;
  actor_ref?: string;
  aggregate?: string;
  type?: string;
  since?: string;
  until?: string;
  limit?: number;
}

export interface SourceEventLike {
  event_id: string;
  event_type: string;
  aggregate_ref: string;
  aggregate_revision: number;
  source: string;
  occurred_at: string;
  cursor?: string;
  correlation: Record<string, string>;
  data: Record<string, unknown>;
}

export const KNOWN_RUNTIME_KINDS = [
  'pa_native',
  'herdr_core',
  'codex',
  'claude_code',
  'opencode',
  'gemini',
  'dsh',
  'acp_custom',
  'cli_custom',
  'fake',
] as const;
export type KnownRuntimeKind = (typeof KNOWN_RUNTIME_KINDS)[number];

export function runtimeKindFromRef(runtimeRef?: string): KnownRuntimeKind | undefined {
  if (!runtimeRef) return undefined;
  const raw = runtimeRef.replace(/^rt_/, '');
  const mapped = raw === 'herdr' ? 'herdr_core' : raw;
  return (KNOWN_RUNTIME_KINDS as readonly string[]).includes(mapped) ? (mapped as KnownRuntimeKind) : undefined;
}

const bad = (message: string) => new ControlPlaneApiError(400, 'invalid_argument', message);

function isSafeRepoRelativePath(path: string): boolean {
  const p = path.trim();
  if (!p || p.length > 200) return false;
  if (p.startsWith('/') || p.startsWith('~') || p.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(p)) return false;
  if (p.split(/[\\/]/).includes('..')) return false;
  return true;
}

export function validateProposalCreateInput(raw: unknown): Omit<ProposalRecord, 'proposal_ref' | 'owner_ref' | 'status' | 'revision' | 'created_at' | 'updated_at'> & { proposal_ref?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('Proposal payload must be an object.');
  const input = raw as Record<string, unknown>;
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || [...title].length > 120) throw bad('Proposal title must be 1-120 characters.');
  const summary = typeof input.summary === 'string' ? input.summary.trim() : '';
  if (!summary || [...summary].length > 2000) throw bad('Proposal summary must be 1-2000 characters.');

  const rawProposer = input.proposer;
  if (!rawProposer || typeof rawProposer !== 'object' || Array.isArray(rawProposer)) {
    throw bad('Proposal proposer is required.');
  }
  const pObj = rawProposer as Record<string, unknown>;
  const pKind = pObj.kind;
  if (pKind !== 'bot' && pKind !== 'agent' && pKind !== 'system') {
    throw bad('Proposal proposer.kind must be bot, agent, or system.');
  }
  const pRef = typeof pObj.ref === 'string' && pObj.ref.trim() ? pObj.ref.trim().slice(0, 120) : undefined;
  if (pKind === 'agent' && !pRef) throw bad('Proposal proposer.ref (run_ref) is required when proposer.kind is agent.');

  if (!Array.isArray(input.options) || input.options.length < 1 || input.options.length > 6) {
    throw bad('Proposal must contain 1-6 options.');
  }
  const seenOptionIds = new Set<string>();
  const options: ProposalOption[] = input.options.map((rawOpt, idx) => {
    if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) {
      throw bad(`Option #${idx + 1} must be an object.`);
    }
    const o = rawOpt as Record<string, unknown>;
    const optionId = typeof o.option_id === 'string' ? o.option_id.trim() : '';
    if (!optionId || optionId.length > 64) throw bad(`Option #${idx + 1} requires a valid option_id.`);
    if (seenOptionIds.has(optionId)) throw bad(`Duplicate option_id: ${optionId}.`);
    seenOptionIds.add(optionId);
    const label = typeof o.label === 'string' ? o.label.trim() : '';
    if (!label || [...label].length > 80) throw bad(`Option "${optionId}" label must be 1-80 characters.`);
    const detail = typeof o.detail === 'string' && o.detail.trim() ? o.detail.trim() : undefined;
    if (detail && [...detail].length > 600) throw bad(`Option "${optionId}" detail must be <= 600 characters.`);
    const riskTier = (o.risk_tier ?? 'low') as unknown;
    if (riskTier !== 'low' && riskTier !== 'medium' && riskTier !== 'high') {
      throw bad(`Option "${optionId}" risk_tier must be low, medium, or high.`);
    }
    const rawImp = o.impact && typeof o.impact === 'object' && !Array.isArray(o.impact) ? (o.impact as Record<string, unknown>) : {};
    const rawFiles = rawImp.files ?? [];
    if (!Array.isArray(rawFiles) || rawFiles.length > 40) throw bad(`Option "${optionId}" impact.files must have at most 40 entries.`);
    const files = rawFiles.map((f) => {
      if (typeof f !== 'string' || !isSafeRepoRelativePath(f)) {
        throw bad(`Option "${optionId}" impact.files must contain repository-relative paths.`);
      }
      return f.trim();
    });
    const rawExt = rawImp.external_writes ?? [];
    if (!Array.isArray(rawExt) || rawExt.length > 10) {
      throw bad(`Option "${optionId}" impact.external_writes must have at most 10 entries.`);
    }
    const externalWrites = rawExt.map((w) => {
      if (typeof w !== 'string' || !w.trim()) throw bad(`Option "${optionId}" impact.external_writes entries must be non-empty strings.`);
      return w.trim().slice(0, 200);
    });
    const impSummary = typeof rawImp.summary === 'string' && rawImp.summary.trim() ? rawImp.summary.trim().slice(0, 200) : undefined;
    return {
      option_id: optionId,
      label,
      ...(detail ? { detail } : {}),
      risk_tier: riskTier,
      impact: { files, external_writes: externalWrites, ...(impSummary ? { summary: impSummary } : {}) },
      ...(o.recommended === true ? { recommended: true } : {}),
    };
  });

  let expiresAt: string | undefined;
  if (input.expires_at !== undefined && input.expires_at !== null) {
    if (typeof input.expires_at !== 'string' || Number.isNaN(Date.parse(input.expires_at))) {
      throw bad('expires_at must be a valid ISO timestamp.');
    }
    expiresAt = new Date(input.expires_at).toISOString();
  }

  const optRef = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : undefined);
  return {
    schema: 'assistant.proposal.v1' as const,
    ...(optRef(input.proposal_ref) ? { proposal_ref: optRef(input.proposal_ref) } : {}),
    title,
    summary,
    proposer: { kind: pKind, ...(pRef ? { ref: pRef } : {}) },
    ...(optRef(input.run_ref) ? { run_ref: optRef(input.run_ref) } : {}),
    ...(optRef(input.bot_ref) ? { bot_ref: optRef(input.bot_ref) } : {}),
    ...(optRef(input.team_ref) ? { team_ref: optRef(input.team_ref) } : {}),
    options,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
  };
}

export function projectProposal(record: ProposalRecord): ProposalItemView {
  const { owner_ref: _owner, ...rest } = record;
  return structuredClone(rest);
}

export function seedProposalsForStore(owner: string): ProposalRecord[] {
  const T = (m: string) => `2026-11-09T${m}:00Z`;
  return [
    {
      schema: 'assistant.proposal.v1',
      proposal_ref: 'prop_sync_strategy_01',
      owner_ref: owner,
      title: '评审纪要同步：增量还是全量重建？',
      summary: '研究小组 Lead 比较了两种同步方式。增量更快但要维护游标；全量重建简单但每次要 8 分钟。',
      proposer: { kind: 'bot', ref: 'bot_research_lead' },
      run_ref: 'run_team_lead_04',
      bot_ref: 'bot_research_lead',
      team_ref: 'team_research_cell',
      options: [
        {
          option_id: 'incremental',
          label: '增量同步',
          detail: '按 updated_at 游标拉取变更，失败时回退全量。',
          risk_tier: 'medium',
          recommended: true,
          impact: { files: ['src/sync/pinax.ts', 'src/sync/cursor.ts'], external_writes: [], summary: '改 2 个文件' },
        },
        {
          option_id: 'rebuild',
          label: '每次全量重建',
          detail: '实现简单，耗时更长。',
          risk_tier: 'low',
          impact: { files: ['src/sync/pinax.ts'], external_writes: [] },
        },
      ],
      status: 'pending',
      expires_at: '2099-11-09T12:00:00Z',
      revision: 1,
      created_at: T('01:40'),
      updated_at: T('01:40'),
    },
    {
      schema: 'assistant.proposal.v1',
      proposal_ref: 'prop_notify_team_02',
      owner_ref: owner,
      title: '周报写完后，是否发到飞书群？',
      summary: '值班管家写完了周报草稿，想把摘要发到「周会」群。这是一次对外写入。',
      proposer: { kind: 'agent', ref: 'run_sub_research_05' },
      run_ref: 'run_sub_research_05',
      bot_ref: 'bot_hermes_steward',
      team_ref: 'team_daily_steward',
      options: [
        {
          option_id: 'send',
          label: '发到群里',
          risk_tier: 'high',
          impact: { files: [], external_writes: ['向飞书「周会」群发 1 条消息'] },
        },
        {
          option_id: 'draft_only',
          label: '只存草稿',
          risk_tier: 'low',
          recommended: true,
          impact: { files: [], external_writes: [] },
        },
      ],
      status: 'pending',
      revision: 1,
      created_at: T('02:05'),
      updated_at: T('02:05'),
    },
    {
      schema: 'assistant.proposal.v1',
      proposal_ref: 'prop_cache_unknown_03',
      owner_ref: owner,
      title: '清理过期缓存目录',
      summary: '上一次决策提交后连接中断，控制面不确定是否已执行。',
      proposer: { kind: 'agent', ref: 'run_sub_research_06' },
      run_ref: 'run_sub_research_06',
      options: [
        {
          option_id: 'clean',
          label: '清理',
          risk_tier: 'medium',
          impact: { files: ['temp/cache/'], external_writes: [] },
        },
      ],
      status: 'reconcile_required',
      revision: 2,
      created_at: T('00:50'),
      updated_at: T('01:10'),
    },
    {
      schema: 'assistant.proposal.v1',
      proposal_ref: 'prop_branch_name_04',
      owner_ref: owner,
      title: '新分支命名',
      summary: '实现者想用 feature/pinax-review-sync 作为工作分支。',
      proposer: { kind: 'agent', ref: 'run_sub_research_05' },
      run_ref: 'run_sub_research_05',
      bot_ref: 'bot_research_lead',
      options: [{ option_id: 'ok', label: '就用这个', risk_tier: 'low', impact: { files: [], external_writes: [] } }],
      status: 'accepted',
      decision: { kind: 'accept', option_id: 'ok', decided_by: owner, decided_at: T('00:30') },
      revision: 2,
      created_at: T('00:20'),
      updated_at: T('00:30'),
    },
  ];
}

// ---------- Audit projection ----------

const SENSITIVE_DETAIL_KEY = /token|secret|password|authorization|cookie|body|content|prompt/i;
const ALLOWED_DETAIL_KEYS = new Set([
  'status', 'decision', 'option_id', 'reason', 'bot_ref', 'run_ref', 'parent_run_ref', 'team_ref',
  'todo_ref', 'goal_ref', 'runtime_kind', 'runtime_ref', 'approval_ref', 'proposal_ref', 'revision',
  'transport', 'endpoint_label', 'fields', 'order', 'before', 'after', 'state', 'tools', 'tags',
  'options', 'external_writes', 'count', 'steps', 'days', 'heatmap', 'source', 'action', 'kind',
  'name', 'last_attempt', 'chat', 'redacted', 'sensitivity', 'suggested_skills', 'stripped_fields',
  'framework_ref', 'tool_mode', 'incognito', 'input_fields', 'approval', 'builtin', 'skills', 'enabled',
  'child_run_ref', 'depth', 'role', 'child_status', 'worktree_ref', 'worktree_mode', 'checkpoint_ref',
  'seq', 'receipt_ref', 'outcome', 'turn_seq', 'queue_state', 'queue_priority', 'target_kind',
  'snoozed_until', 'evidence_ref', 'intent_ref', 'error_code', 'review_needed', 'changed', 'minutes',
]);

function inferAggregateKind(aggregateRef: string, eventType: string, data: Record<string, unknown>): string {
  if (typeof data.aggregate_kind === 'string' && data.aggregate_kind) return data.aggregate_kind.slice(0, 30);
  if (aggregateRef.startsWith('run_')) return 'run';
  if (aggregateRef.startsWith('prop_')) return 'proposal';
  if (aggregateRef.startsWith('todo_') || aggregateRef.startsWith('note_')) return 'todo';
  if (aggregateRef.startsWith('bot_')) return 'bot';
  if (aggregateRef.startsWith('team_')) return 'team';
  if (aggregateRef.startsWith('approval_') || aggregateRef.startsWith('appr_')) return 'approval';
  if (aggregateRef.startsWith('cn_')) return 'connector';
  if (aggregateRef.startsWith('ai_') || aggregateRef.startsWith('pai_')) return 'action_intent';
  if (aggregateRef.startsWith('route_')) return 'route_policy';
  if (aggregateRef.startsWith('sk_')) return 'skill';
  if (aggregateRef.startsWith('mcp_')) return 'mcp_server';
  if (aggregateRef.startsWith('mem_')) return 'memory';
  if (aggregateRef.startsWith('app_')) return 'prompt_app';
  if (aggregateRef.startsWith('goal_')) return 'goal';
  if (aggregateRef.startsWith('wt_')) return 'worktree';
  if (aggregateRef.startsWith('chk_')) return 'checkpoint';
  const prefix = eventType.split('.')[0];
  if (prefix && ['run', 'proposal', 'todo', 'bot', 'team', 'approval', 'connector', 'goal', 'worktree', 'checkpoint'].includes(prefix)) {
    return prefix;
  }
  return 'other';
}

function inferActor(event: SourceEventLike): AuditEntryView['actor'] {
  const explicit = event.data.actor;
  if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) {
    const a = explicit as Record<string, unknown>;
    const kind = a.kind === 'user' || a.kind === 'bot' || a.kind === 'agent' || a.kind === 'system' ? a.kind : 'system';
    return {
      kind,
      ...(typeof a.ref === 'string' && a.ref && kind !== 'user' ? { ref: a.ref } : {}),
      ...(typeof a.label === 'string' && a.label ? { label: a.label.slice(0, 60) } : kind === 'user' ? { label: '你' } : {}),
    };
  }
  const t = event.event_type;
  if (t.endsWith('.expired') || t.includes('reconcile') || t.startsWith('scheduler.') || t.startsWith('runtime.') || t.startsWith('attention.woke') || t.startsWith('herdr.')) {
    return { kind: 'system', label: '控制面' };
  }
  if (t === 'proposal.created' || t === 'approval.created') {
    if (event.correlation.run_ref) return { kind: 'agent', ref: event.correlation.run_ref };
    if (event.correlation.bot_ref) return { kind: 'bot', ref: event.correlation.bot_ref };
  }
  if (t.startsWith('run.') || t.startsWith('subagent.') || t.startsWith('chat.turn')) {
    if (event.correlation.bot_ref) return { kind: 'bot', ref: event.correlation.bot_ref };
    if (event.correlation.run_ref) return { kind: 'agent', ref: event.correlation.run_ref };
    return { kind: 'agent' };
  }
  if (t.startsWith('connector.') && t !== 'connector.created' && t !== 'connector.deleted') {
    return { kind: 'system', label: '连接器' };
  }
  return { kind: 'user', label: '你' };
}

function inferOutcome(event: SourceEventLike): AuditEntryView['outcome'] {
  if (event.data.outcome === 'ok' || event.data.outcome === 'denied' || event.data.outcome === 'failed' || event.data.outcome === 'unknown') {
    return event.data.outcome;
  }
  const t = event.event_type;
  if (t.endsWith('.denied') || t.endsWith('_denied') || t.includes('permission_denied') || t.includes('security_denied') || t.includes('rejected')) return 'denied';
  if (t.includes('failed') || t.includes('error')) return 'failed';
  if (t.includes('reconcile') || t.includes('unknown') || event.data.status === 'unknown' || event.data.status === 'reconcile_required') {
    return 'unknown';
  }
  return 'ok';
}

function sanitizeDetail(event: SourceEventLike, locked: boolean): Record<string, unknown> {
  const sourceDetail =
    event.data.detail && typeof event.data.detail === 'object' && !Array.isArray(event.data.detail)
      ? (event.data.detail as Record<string, unknown>)
      : event.data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sourceDetail)) {
    if (SENSITIVE_DETAIL_KEY.test(k)) {
      out[k] = '[redacted]';
      continue;
    }
    if (locked && k === 'reason') {
      out[k] = '[redacted]';
      continue;
    }
    if (!ALLOWED_DETAIL_KEYS.has(k) && !k.endsWith('_count') && !k.endsWith('_ms') && !k.endsWith('_ref')) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 160);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 12).map((x) => (typeof x === 'string' ? x.slice(0, 80) : x));
  }
  return out;
}

function summarizeEvent(event: SourceEventLike): string {
  if (typeof event.data.summary === 'string' && event.data.summary.trim() && !SENSITIVE_DETAIL_KEY.test(event.data.summary)) {
    return event.data.summary.trim().slice(0, 300);
  }
  const t = event.event_type;
  if (t === 'proposal.created') return `提出方案「${String(event.data.title ?? event.aggregate_ref)}」`;
  if (t === 'proposal.decided') return `决策方案 ${event.aggregate_ref}：${String(event.data.decision ?? '')}`;
  if (t === 'proposal.expired') return `方案已过期：${event.aggregate_ref}`;
  if (t === 'approval.created') return `请求审批：${event.correlation.run_ref ?? event.aggregate_ref}`;
  if (t === 'approval.decided') return `审批结果（${String(event.data.status ?? '')}）：${event.correlation.run_ref ?? event.aggregate_ref}`;
  if (t === 'todo.created') return `创建待办「${String(event.data.title ?? event.aggregate_ref)}」`;
  if (t === 'todo.updated') return `更新待办「${String(event.data.title ?? event.aggregate_ref)}」`;
  if (t === 'todo.deleted') return `删除待办 ${event.aggregate_ref}`;
  if (t === 'goal.created') return `新建目标 ${event.aggregate_ref}`;
  if (t === 'goal.completed') return `完成目标 ${event.aggregate_ref}`;
  if (t === 'run.status_changed') return `Run ${event.aggregate_ref} 状态变为 ${String(event.data.status ?? 'unknown')}`;
  if (t === 'run.steered') return `引导 Run ${event.aggregate_ref}`;
  if (t === 'run.subagent_spawned') return `派生子任务 ${String(event.data.child_run_ref ?? '')}`;
  return `${t} (${event.aggregate_ref})`.slice(0, 300);
}

export function projectAuditEntry(source: SourceEventLike, locked: boolean): AuditEntryView {
  const event = { ...source, data: redactAuditDetail(source.data) };
  const seq = Number(event.cursor) || 0;
  return {
    schema: 'assistant.audit_entry.v1',
    entry_ref: `aud_${String(seq).padStart(5, '0')}`,
    seq,
    occurred_at: event.occurred_at,
    actor: inferActor(event),
    event_type: event.event_type,
    aggregate_kind: inferAggregateKind(event.aggregate_ref, event.event_type, event.data),
    aggregate_ref: event.aggregate_ref,
    summary: summarizeEvent(event),
    outcome: inferOutcome(event),
    detail: sanitizeDetail(event, locked),
    ...(event.correlation.correlation_id ? { correlation_id: event.correlation.correlation_id } : {}),
  };
}

export function queryAuditEntries(
  events: SourceEventLike[],
  owner: string,
  ownedGoalRefs: Set<string>,
  query: AuditQuery,
  locked: boolean,
): { entries: AuditEntryView[]; next_cursor?: string } {
  let cursorBefore = Number.POSITIVE_INFINITY;
  if (query.cursor !== undefined && query.cursor !== '') {
    const n = Number(query.cursor);
    if (!Number.isInteger(n) || n < 0) throw bad('cursor must be a non-negative integer.');
    cursorBefore = n;
  }
  if (query.actor !== undefined && query.actor !== '' && !['user', 'bot', 'agent', 'system'].includes(query.actor)) {
    throw bad('actor must be user, bot, agent, or system.');
  }
  if (query.since !== undefined && query.since !== '' && Number.isNaN(Date.parse(query.since))) {
    throw bad('since must be a valid ISO timestamp.');
  }
  if (query.until !== undefined && query.until !== '' && Number.isNaN(Date.parse(query.until))) {
    throw bad('until must be a valid ISO timestamp.');
  }
  let limit = 50;
  if (query.limit !== undefined) {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 200) {
      throw bad('limit must be an integer in 1..200.');
    }
    limit = query.limit;
  }

  const sinceMs = query.since ? Date.parse(query.since) : undefined;
  const untilMs = query.until ? Date.parse(query.until) : undefined;

  const ownerEvents = events.filter(e => e.correlation.owner_ref !== undefined
    ? e.correlation.owner_ref === owner : ownedGoalRefs.has(e.correlation.goal_ref ?? ''));
  const entries = ownerEvents
    .map((e) => projectAuditEntry(e, locked))
    .filter((e) => e.seq < cursorBefore)
    .filter((e) => !query.actor || e.actor.kind === query.actor)
    .filter((e) => !query.actor_ref || e.actor.ref === query.actor_ref)
    .filter((e) => !query.aggregate || e.aggregate_kind === query.aggregate)
    .filter((e) => !query.type || e.event_type === query.type || e.event_type.startsWith(`${query.type}.`))
    .filter((e) => {
      const ms = Date.parse(e.occurred_at);
      if (sinceMs !== undefined && ms < sinceMs) return false;
      if (untilMs !== undefined && ms > untilMs) return false;
      return true;
    })
    .sort((a, b) => b.seq - a.seq);

  const page = entries.slice(0, limit);
  const nextCursor = entries.length > limit && page.length > 0 ? String(page[page.length - 1]!.seq) : undefined;
  return { entries: page, ...(nextCursor ? { next_cursor: nextCursor } : {}) };
}
