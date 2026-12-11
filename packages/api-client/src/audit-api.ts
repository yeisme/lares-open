import { type AuditPage, type AuditQuery, type DecisionKind, type ProposalItem, type RunApprovalItem, normalizeAuditPage, normalizeProposal, normalizeRunApproval } from '@pa/contracts'

export { normalizeAuditPage, normalizeProposal, normalizeRunApproval }

/**
 * 决策项与审计（assistant.agents_audit.v1）的传输接口。
 * 写入只返回实体，调用方随后重拉快照，不做乐观更新；缺 capability 时 mock 与 live 一致地拒绝（capability_missing）。
 */
export interface AuditTransport {
  listProposals(query?: { status?: string }): Promise<ProposalItem[]>
  /** 驳回 / 要求修改必须带 reason；If-Match = revision；同 key 同内容重放返回原结果 */
  decideProposal(input: {
    proposalRef: string
    kind: DecisionKind
    optionId?: string
    reason?: string
    expectedRevision: number
    idempotencyKey: string
  }): Promise<{ proposal: ProposalItem; replayed: boolean }>
  /** 既有后端路由 POST /v1/approvals/:ref；deny 必须带 feedback */
  decideRunApproval(input: { approvalRef: string; decision: 'approve' | 'deny'; feedback?: string; idempotencyKey: string }): Promise<RunApprovalItem>
  listAudit(query?: AuditQuery): Promise<AuditPage>
}

export function auditQueryString(q: AuditQuery = {}): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}
