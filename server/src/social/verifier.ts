import { ControlPlaneApiError } from '../errors.js';
import type { SocialRecord } from './repository.js';
import type { Group, SocialService } from './service.js';
import { hasSecret, invalid, locked423, notFound, oneOf, REDACTED, rid, stripSecrets } from './util.js';

export type Verdict = 'verified' | 'rework' | 'needs_human';

export type CheckName = 'citation' | 'budget' | 'consistency' | 'taste';
export const CHECK_NAMES: readonly CheckName[] = ['citation', 'budget', 'consistency', 'taste'];

export type ReviewInput = {
  author_ref: string;
  reviewer_ref: string;
  round: number;
  checks: Record<CheckName, boolean>;
};

export class VerifierError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Independent reviewer only. Same bot reviewing itself is rejected. At most two rework rounds, then a human ruling. */
export function reviewDeliverable(input: ReviewInput): { verdict: Verdict; failed: CheckName[] } {
  if (!input.author_ref || !input.reviewer_ref) {
    throw new VerifierError(400, 'invalid_argument', 'author_ref and reviewer_ref are required.');
  }
  if (input.author_ref === input.reviewer_ref) {
    throw new VerifierError(400, 'self_review_forbidden', 'The author cannot stamp their own deliverable.');
  }
  const failed = CHECK_NAMES.filter((name) => input.checks[name] !== true);
  if (failed.length === 0) return { verdict: 'verified', failed };
  if (input.round >= 2) return { verdict: 'needs_human', failed };
  return { verdict: 'rework', failed };
}

export interface VerifierReceipt extends SocialRecord {
  receipt_ref: string;
  target_kind: 'mission' | 'deliverable' | 'group';
  target_ref: string;
  group_ref?: string;
  author_ref: string;
  reviewer_ref: string;
  round: number;
  checks: Record<CheckName, boolean>;
  verdict: Verdict;
  failed: CheckName[];
  notes?: string;
  at: string;
}

export class VerifierBook {
  constructor(private readonly svc: SocialService) {}

  private view(r: VerifierReceipt, locked: boolean) {
    const { ref: _r, owner_ref: _o, ...rest } = r;
    void _r;
    void _o;
    return {
      schema: 'assistant.verifier_loop.v1' as const,
      ...rest,
      ...(locked ? { notes: undefined, redacted_preview: REDACTED } : {}),
    };
  }

  list(owner: string, spaceRef?: string) {
    const locked = this.svc.isLocked(owner);
    const items = this.svc.repo
      .list<VerifierReceipt>('verifier', owner, (r) => !spaceRef || r.space_ref === spaceRef)
      .map((r) => this.view(r, locked));
    return { schema: 'assistant.verifier_receipts.v1', receipts: items, locked };
  }

  latestForTarget(owner: string, targetKind: VerifierReceipt['target_kind'], targetRef: string): VerifierReceipt | undefined {
    return this.svc.repo
      .list<VerifierReceipt>('verifier', owner, (r) => r.target_kind === targetKind && r.target_ref === targetRef)
      .sort((a, b) => a.round - b.round)
      .at(-1);
  }

  verify(owner: string, raw: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before stamping verification.');
    if (hasSecret(raw)) throw invalid('Verification payload contains secret-like strings.', { reason: 'secret_detected' });

    const targetKind = raw.target_kind === undefined
      ? 'deliverable'
      : oneOf(raw.target_kind, ['mission', 'deliverable', 'group'] as const, 'target_kind');
    const targetRef = typeof raw.target_ref === 'string' && raw.target_ref.trim() ? raw.target_ref.trim() : rid('dlv');
    const authorRef = typeof raw.author_ref === 'string' ? raw.author_ref.trim() : '';
    const reviewerRef = typeof raw.reviewer_ref === 'string' ? raw.reviewer_ref.trim() : '';
    if (!authorRef || !reviewerRef) throw invalid('author_ref and reviewer_ref are required.');

    const spaceRef = typeof raw.space_ref === 'string' && raw.space_ref ? raw.space_ref : undefined;
    if (spaceRef) this.svc.space(owner, spaceRef);

    const groupRef = typeof raw.group_ref === 'string' && raw.group_ref ? raw.group_ref : undefined;
    const group = groupRef ? this.svc.repo.get<Group>('group', groupRef, owner) : undefined;
    if (groupRef && !group) throw notFound('group', groupRef);

    const prior = this.latestForTarget(owner, targetKind, targetRef);
    const nextRound = (prior?.round ?? 0) + 1;
    const explicitRound = typeof raw.round === 'number' && Number.isFinite(raw.round) ? Math.max(1, Math.trunc(raw.round)) : undefined;
    const round = explicitRound !== undefined ? Math.max(nextRound, explicitRound) : nextRound;

    const rawChecks = (raw.checks && typeof raw.checks === 'object' ? raw.checks : {}) as Record<string, unknown>;
    const checks = Object.fromEntries(CHECK_NAMES.map((k) => [k, rawChecks[k] === true])) as Record<CheckName, boolean>;

    let outcome: { verdict: Verdict; failed: CheckName[] };
    try {
      outcome = reviewDeliverable({ author_ref: authorRef, reviewer_ref: reviewerRef, round, checks });
    } catch (err) {
      if (err instanceof VerifierError) {
        throw new ControlPlaneApiError(err.status, err.code, err.message, false, 'assign_distinct_verifier');
      }
      throw err;
    }

    const receiptRef = rid('vrf');
    const notes = typeof raw.notes === 'string' && raw.notes.trim() ? stripSecrets(raw.notes.trim().slice(0, 300)) : undefined;
    const rec: VerifierReceipt = {
      ref: receiptRef,
      receipt_ref: receiptRef,
      owner_ref: owner,
      ...(spaceRef ?? group?.space_ref ? { space_ref: spaceRef ?? group?.space_ref } : {}),
      revision: 1,
      target_kind: targetKind,
      target_ref: targetRef,
      ...(groupRef ? { group_ref: groupRef } : {}),
      author_ref: authorRef,
      reviewer_ref: reviewerRef,
      round,
      checks,
      verdict: outcome.verdict,
      failed: outcome.failed,
      ...(notes ? { notes } : {}),
      at: this.svc.iso(),
    };
    this.svc.repo.put('verifier', rec);

    if (group) {
      this.syncGroupVerification(owner, group, rec);
    }

    return this.view(rec, false);
  }

  private syncGroupVerification(owner: string, group: Group, rec: VerifierReceipt) {
    const orch = this.svc.orch(owner, group.ref);
    if (rec.verdict === 'rework') {
      group.messages.push({
        message_ref: rid('msg'),
        author_kind: 'bot',
        author_ref: rec.reviewer_ref,
        text: `[独立质检 · 第 ${rec.round} 轮打回] 未通过检查项：${rec.failed.join(', ')}${rec.notes ? ` · ${rec.notes}` : ''}`,
        channel: 'group',
        kind: 'turn',
        blocks: [{ type: 'status_note', verdict: 'rework', round: rec.round, failed: rec.failed, receipt_ref: rec.receipt_ref }],
        at: rec.at,
      });
      group.revision++;
      this.svc.repo.put('group', group);
      return;
    }

    if (rec.verdict === 'needs_human') {
      const rulingRef = rid('rul');
      const block = {
        type: 'decision_matrix',
        ruling_ref: rulingRef,
        reason: 'disagreement',
        verifier_receipt_ref: rec.receipt_ref,
        title: `质检连续 ${rec.round} 轮未通过（${rec.failed.join(', ')}），请人工裁决`,
        options: [
          { option_id: 'continue', label: '人工放行并继续推进', pros: ['解除挂起'], cons: ['保留未通过告警'], cost_units: 5 },
          { option_id: 'summarize_stop', label: '收敛总结后结案', pros: ['保留现有成果'], cons: ['不再返工'], cost_units: 5 },
          { option_id: 'stop', label: '中止当前交付并重排', pros: ['零额外消耗'], cons: ['需重新分派'], cost_units: 0 },
        ],
      };
      orch.status = 'suspended_for_ruling';
      orch.pending_ruling = { ruling_ref: rulingRef, reason: 'disagreement', block };
      orch.revision++;
      this.svc.repo.put('orch', orch);
      group.messages.push({
        message_ref: rid('msg'),
        author_kind: 'system',
        author_ref: 'system',
        text: `独立质检第 ${rec.round} 轮仍未通过（${rec.failed.join(', ')}），已挂起等待人工拍板。`,
        channel: 'group',
        kind: 'ruling',
        blocks: [block],
        at: rec.at,
      });
      group.revision++;
      this.svc.repo.put('group', group);
    }
  }
}
