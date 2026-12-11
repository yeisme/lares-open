/**
 * assistant.agents_audit.v1 的客户端投影：Run 调度者归属、决策项（方案 / Run 审批）、审计日志、待办标签。
 * 由控制面生产；客户端只投影，未知枚举一律 fail-closed（unknown 只能对账，不能重试）。
 */

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d)
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const pick = <T extends string>(allowed: readonly T[], raw: unknown, fallback: T): T =>
  typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback
const oneOf = <T extends string>(allowed: readonly T[], raw: unknown): T | undefined => allowed.find((x) => x === raw)

// ---------- Run 调度者 ----------

export const DISPATCHER_KINDS = ['user', 'bot', 'team', 'schedule', 'todo'] as const
export type DispatcherKind = (typeof DISPATCHER_KINDS)[number]
/** 谁派了这个 Agent；缺字段即「来源未知」，客户端不猜 */
export interface RunDispatcher {
  kind: DispatcherKind | 'unsupported'
  ref?: string
}

export function normalizeDispatcher(raw: unknown): RunDispatcher | undefined {
  if (raw === undefined || raw === null) return undefined
  const r = rec(raw)
  return { kind: oneOf(DISPATCHER_KINDS, r.kind) ?? 'unsupported', ...(optStr(r.ref) ? { ref: String(r.ref) } : {}) }
}

// ---------- 决策项 ----------

export const RISK_TIERS = ['low', 'medium', 'high'] as const
export type RiskTier = (typeof RISK_TIERS)[number] | 'unknown'

export interface ProposalImpact {
  /** 会改到的文件（仓库内相对路径，服务端已脱敏） */
  files: string[]
  /** 会发生的外部写入摘要（例如「发一条飞书消息」）；空数组 = 不对外写 */
  external_writes: string[]
  summary?: string
}

export interface ProposalOption {
  option_id: string
  label: string
  detail?: string
  risk_tier: RiskTier
  impact: ProposalImpact
  recommended: boolean
}

export const PROPOSAL_STATUSES = ['pending', 'accepted', 'rejected', 'revision_requested', 'expired', 'unknown'] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]
export const DECISION_KINDS = ['accept', 'reject', 'request_revision'] as const
export type DecisionKind = (typeof DECISION_KINDS)[number]

export interface ProposalDecision {
  kind: DecisionKind
  option_id?: string
  reason?: string
  decided_by: string
  decided_at: string
}

export interface ProposalItem {
  schema: 'assistant.proposal.v1'
  proposal_ref: string
  title: string
  summary: string
  /** 提出者：Bot 或某个 Agent（Run） */
  proposer: { kind: 'bot' | 'agent' | 'system'; ref?: string }
  run_ref?: string
  bot_ref?: string
  team_ref?: string
  options: ProposalOption[]
  status: ProposalStatus
  raw_status?: string
  decision?: ProposalDecision
  expires_at?: string
  revision: number
  created_at: string
  updated_at: string
}

const strList = (raw: unknown, max: number, len = 200) =>
  Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, max).map((s) => s.slice(0, len)) : []

function normalizeOption(raw: unknown): ProposalOption | undefined {
  const o = rec(raw)
  const id = optStr(o.option_id)
  if (!id) return undefined
  const imp = rec(o.impact)
  return {
    option_id: id,
    label: str(o.label, id).slice(0, 80),
    detail: optStr(o.detail)?.slice(0, 600),
    risk_tier: oneOf(RISK_TIERS, o.risk_tier) ?? 'unknown',
    impact: { files: strList(imp.files, 40), external_writes: strList(imp.external_writes, 10), summary: optStr(imp.summary)?.slice(0, 200) },
    recommended: o.recommended === true,
  }
}

function normalizeDecision(raw: unknown): ProposalDecision | undefined {
  if (!raw) return undefined
  const d = rec(raw)
  const kind = oneOf(DECISION_KINDS, d.kind)
  if (!kind) return undefined
  return {
    kind,
    option_id: optStr(d.option_id),
    reason: optStr(d.reason)?.slice(0, 1000),
    decided_by: str(d.decided_by, 'unknown'),
    decided_at: str(d.decided_at, new Date(0).toISOString()),
  }
}

export function normalizeProposal(raw: unknown): ProposalItem | undefined {
  const p = rec(raw)
  const ref = optStr(p.proposal_ref)
  if (!ref) return undefined
  const pr = rec(p.proposer)
  return {
    schema: 'assistant.proposal.v1',
    proposal_ref: ref,
    title: str(p.title).slice(0, 120),
    summary: str(p.summary).slice(0, 2000),
    proposer: { kind: pick(['bot', 'agent', 'system'] as const, pr.kind, 'system'), ...(optStr(pr.ref) ? { ref: String(pr.ref) } : {}) },
    run_ref: optStr(p.run_ref),
    bot_ref: optStr(p.bot_ref),
    team_ref: optStr(p.team_ref),
    options: (Array.isArray(p.options) ? p.options : []).map(normalizeOption).filter((o): o is ProposalOption => Boolean(o)).slice(0, 6),
    status: pick(PROPOSAL_STATUSES, p.status, 'unknown'),
    raw_status: typeof p.status === 'string' ? p.status : undefined,
    decision: normalizeDecision(p.decision),
    expires_at: optStr(p.expires_at),
    revision: Number(p.revision ?? 1) || 1,
    created_at: str(p.created_at, new Date(0).toISOString()),
    updated_at: str(p.updated_at, new Date(0).toISOString()),
  }
}

/** 只有 pending 才可决策；unknown 只能对账，其它终态只读 */
export function proposalActionable(p: Pick<ProposalItem, 'status'>): boolean {
  return p.status === 'pending'
}

// ---------- Run 审批（快照 approvals[]） ----------

export const RUN_APPROVAL_STATUSES = ['pending', 'approved', 'denied', 'expired', 'unknown'] as const
export type RunApprovalStatus = (typeof RUN_APPROVAL_STATUSES)[number]

export interface RunApprovalItem {
  approval_ref: string
  run_ref: string
  parent_run_ref?: string
  team_ref?: string
  subagent_label?: string
  feedback?: string
  status: RunApprovalStatus
  revision: number
  created_at: string
  updated_at: string
}

export function normalizeRunApproval(raw: unknown): RunApprovalItem | undefined {
  const a = rec(raw)
  const ref = optStr(a.approval_ref) ?? optStr(a.ref)
  const run = optStr(a.run_ref)
  if (!ref || !run) return undefined
  return {
    approval_ref: ref,
    run_ref: run,
    parent_run_ref: optStr(a.parent_run_ref),
    team_ref: optStr(a.team_ref),
    subagent_label: optStr(a.subagent_label)?.slice(0, 80),
    feedback: optStr(a.feedback)?.slice(0, 1000),
    status: pick(RUN_APPROVAL_STATUSES, a.status, 'unknown'),
    revision: Number(a.revision ?? 1) || 1,
    created_at: str(a.created_at, new Date(0).toISOString()),
    updated_at: str(a.updated_at, new Date(0).toISOString()),
  }
}

// ---------- 审计日志 ----------

export const AUDIT_ACTOR_KINDS = ['user', 'bot', 'agent', 'system'] as const
export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number] | 'unsupported'

export interface AuditEntry {
  schema: 'assistant.audit_entry.v1'
  entry_ref: string
  seq: number
  occurred_at: string
  actor: { kind: AuditActorKind; ref?: string; label?: string }
  /** 例如 run.created / proposal.decided / todo.dispatched；客户端不枚举，原样显示 */
  event_type: string
  aggregate_kind: string
  aggregate_ref: string
  summary: string
  outcome: 'ok' | 'denied' | 'failed' | 'unknown'
  /** 服务端已打码的事件摘要（键值只读展示）；敏感值形如「[redacted]」 */
  detail: Record<string, unknown>
  correlation_id?: string
}

export function normalizeAuditEntry(raw: unknown): AuditEntry | undefined {
  const e = rec(raw)
  const ref = optStr(e.entry_ref)
  if (!ref) return undefined
  const a = rec(e.actor)
  return {
    schema: 'assistant.audit_entry.v1',
    entry_ref: ref,
    seq: Number(e.seq ?? 0) || 0,
    occurred_at: str(e.occurred_at, new Date(0).toISOString()),
    actor: {
      kind: oneOf(AUDIT_ACTOR_KINDS, a.kind) ?? 'unsupported',
      ...(optStr(a.ref) ? { ref: String(a.ref) } : {}),
      ...(optStr(a.label) ? { label: String(a.label).slice(0, 60) } : {}),
    },
    event_type: str(e.event_type, 'unknown').slice(0, 60),
    aggregate_kind: str(e.aggregate_kind, 'unknown').slice(0, 30),
    aggregate_ref: str(e.aggregate_ref),
    summary: str(e.summary).slice(0, 300),
    outcome: pick(['ok', 'denied', 'failed', 'unknown'] as const, e.outcome, 'unknown'),
    detail: rec(e.detail),
    correlation_id: optStr(e.correlation_id),
  }
}

export interface AuditPage {
  entries: AuditEntry[]
  next_cursor?: string
}

export function normalizeAuditPage(raw: unknown): AuditPage {
  const r = rec(raw)
  return {
    entries: (Array.isArray(r.entries) ? r.entries : []).map(normalizeAuditEntry).filter((e): e is AuditEntry => Boolean(e)),
    next_cursor: optStr(r.next_cursor),
  }
}

export interface AuditQuery {
  cursor?: string
  actor?: AuditActorKind
  actor_ref?: string
  aggregate?: string
  type?: string
  since?: string
  until?: string
  limit?: number
}

// ---------- 待办标签 ----------

export const TODO_TAG_MAX = 8
export const TODO_TAG_LEN = 24

/** 去首尾空白、去掉开头的 #、去重（大小写不敏感，保留首次出现的写法）、最多 8 个、每个 1–24 字符 */
export function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of raw) {
    if (typeof v !== 'string') continue
    const t = v.trim().replace(/^#+/, '').trim()
    if (!t || [...t].length > TODO_TAG_LEN || /[\s,]/.test(t)) continue
    const k = t.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    out.push(t)
    if (out.length >= TODO_TAG_MAX) break
  }
  return out
}
