import type { SocialRecord } from './repository.js';
import type { SocialService } from './service.js';
import type { TasteBook } from './taste.js';
import type { Genome } from './genome.js';
import { wireBlocks } from './wire.js';
import { checkIfMatch, conflict, etagOf, invalid, isObj, locked423, notFound, oneOf, REDACTED, rid, sha256, str, stripSecrets } from './util.js';
import { ControlPlaneApiError } from '../errors.js';

interface Hunk extends SocialRecord {
  doc_ref: string; proposal_ref: string; index: number; op: 'insert' | 'delete' | 'replace'; before: string; after: string;
  base_start: number; base_len: number; new_blocks: string[]; author_ref: string; status: 'pending' | 'accepted' | 'rejected'; reject_reason?: string;
}
interface Doc extends SocialRecord { blocks: string[]; proposals: Array<{ proposal_ref: string; base_blocks: string[] }> }

type Raw = { base_start: number; base_len: number; new_blocks: string[] };

export function lcsHunks(a: string[], b: string[]): Raw[] {
  const n = a.length, m = b.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: Raw[] = [];
  let cur: Raw | undefined;
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { if (cur) { out.push(cur); cur = undefined; } i++; j++; continue; }
    cur ??= { base_start: i, base_len: 0, new_blocks: [] };
    if (i < n && (j >= m || t[i + 1]![j]! >= t[i]![j + 1]!)) { cur.base_len++; i++; } else { cur.new_blocks.push(b[j]!); j++; }
  }
  if (cur) out.push(cur);
  return out;
}

const toBlocks = (v: unknown, text: unknown): string[] | undefined => {
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[];
  if (typeof text === 'string') return text.split(/\n{2,}/).filter((s) => s.length);
  return undefined;
};

/** Merge: base blocks with only accepted hunks applied. Pending/rejected keep the base. */
export function mergeBlocks(base: string[], hunks: Hunk[]): string[] {
  const out: string[] = [];
  let pos = 0;
  for (const h of [...hunks].sort((x, y) => x.index - y.index)) {
    out.push(...base.slice(pos, h.base_start));
    if (h.status === 'accepted') out.push(...h.new_blocks); else out.push(...base.slice(h.base_start, h.base_start + h.base_len));
    pos = h.base_start + h.base_len;
  }
  out.push(...base.slice(pos));
  return out;
}

export class CanvasService {
  constructor(private readonly svc: SocialService, private readonly taste: TasteBook) {}

  private doc(owner: string, ref: string): Doc {
    const d = this.svc.repo.get<Doc>('canvas_doc', ref, owner);
    if (!d) throw notFound('canvas', ref);
    return d;
  }
  private hunks(owner: string, docRef: string, proposalRef?: string): Hunk[] {
    return this.svc.repo.list<Hunk>('hunk', owner, (h) => h.doc_ref === docRef && (!proposalRef || h.proposal_ref === proposalRef)).sort((a, b) => a.index - b.index);
  }
  private view(owner: string, d: Doc, locked: boolean) {
    const last = d.proposals.at(-1);
    const hs = this.hunks(owner, d.ref, last?.proposal_ref).map((h) => ({
      hunk_id: h.ref, index: h.index, op: h.op, before: locked ? '' : h.before, after: locked ? '' : h.after, author_ref: h.author_ref, status: h.status,
      ...(h.reject_reason && !locked ? { reject_reason: h.reject_reason } : {}), ...(locked ? { redacted_preview: REDACTED } : {}),
    }));
    return {
      schema: 'assistant.canvas_collab.v1', canvas_ref: d.ref, view: 'diff', revision: d.revision, etag: etagOf(d.revision), hunks: hs,
      ...(last ? { proposal_ref: last.proposal_ref } : {}),
      text: locked ? '' : d.blocks.join('\n\n'), ...(locked ? { redacted_preview: REDACTED } : {}),
    };
  }

  private writebackDigest(owner: string, d: Doc, proposalRef: string): string {
    const proposal = d.proposals.find((item) => item.proposal_ref === proposalRef)
    const hunks = this.hunks(owner, d.ref, proposalRef).map((h) => ({ hunk_id: h.ref, index: h.index, op: h.op, before: h.before, after: h.after, status: h.status }))
    return sha256({ canvas_ref: d.ref, revision: d.revision, proposal_ref: proposal?.proposal_ref ?? proposalRef, hunks })
  }

  get(owner: string, ref: string) { return this.view(owner, this.doc(owner, ref), this.svc.isLocked(owner)); }

  propose(owner: string, docRef: string, input: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before editing the canvas.');
    let d = this.svc.repo.get<Doc>('canvas_doc', docRef, owner);
    if (!d) {
      const base = toBlocks(input.base_blocks, input.base_text);
      if (!base) throw invalid('base_blocks or base_text required for a new canvas', { field: 'base_blocks' });
      d = { ref: docRef, owner_ref: owner, revision: 1, blocks: base.map(stripSecrets), proposals: [] };
    }
    const lastP = d.proposals.at(-1);
    if (lastP && this.hunks(owner, d.ref, lastP.proposal_ref).some((h) => h.status === 'pending')) throw conflict('proposal_pending', 'Decide the pending hunks before requesting a new proposal.');
    const instruction = str(input.instruction, 'instruction', 400, false);
    const authorRef = typeof input.mention === 'string' ? input.mention : typeof input.author_ref === 'string' ? input.author_ref : 'bot_canvas';
    const range = isObj(input.range) ? input.range : {};
    const from = Math.max(0, Math.trunc(Number(range.from ?? 0)));
    const to = Math.min(d.blocks.length - 1, Math.trunc(Number(range.to ?? d.blocks.length - 1)));
    let proposed = toBlocks(input.proposed_blocks, input.proposed_text);
    if (!proposed) {
      // Deterministic local stub for rewrite/check/tabulate; real runtimes plug in later.
      proposed = d.blocks.map((b, i) => {
        if (i < from || i > to) return b;
        if (/tabulate|表格/i.test(instruction)) return `| 内容 |\n| --- |\n| ${b.replace(/\|/g, '/')} |`;
        if (/check|核对|检查/i.test(instruction)) return `${b} [已核对]`;
        const t = b.replace(/\s+/g, ' ').trim();
        return /[。.!?！？]$/.test(t) ? t : `${t}。`;
      });
    }
    proposed = proposed.map(stripSecrets);
    const proposal_ref = rid('prop');
    const raw = lcsHunks(d.blocks, proposed);
    d.proposals.push({ proposal_ref, base_blocks: [...d.blocks] });
    d.revision++;
    this.svc.repo.put('canvas_doc', d);
    raw.forEach((r, index) => {
      const op = r.base_len === 0 ? 'insert' : r.new_blocks.length === 0 ? 'delete' : 'replace';
      this.svc.repo.put<Hunk>('hunk', {
        ref: `hunk_${proposal_ref.slice(5)}_${index}`, owner_ref: owner, revision: 1, doc_ref: d!.ref, proposal_ref, index, op,
        before: d!.blocks.slice(r.base_start, r.base_start + r.base_len).join('\n\n'), after: r.new_blocks.join('\n\n'),
        base_start: r.base_start, base_len: r.base_len, new_blocks: r.new_blocks, author_ref: authorRef, status: 'pending',
      });
    });
    const v = this.view(owner, d, false);
    const payload_digest = this.writebackDigest(owner, d, proposal_ref)
    return { ...v, ui_blocks: wireBlocks([{ type: 'diff_proposal', proposal_ref, hunk_count: raw.length, keys: { next: ']', prev: '[', accept: 'A', reject: 'X' } }]), external_write: { status: 'not_requested', requires: 'tier2_payload_digest_approval', payload_digest } };
  }

  writeback(owner: string, docRef: string, input: Record<string, unknown>, ifMatch: string | undefined, idempotencyKey: string) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before writing back the canvas.')
    if (!idempotencyKey.trim()) throw invalid('Idempotency-Key is required for canvas write-back.', { field: 'idempotency-key' })
    const d = this.doc(owner, docRef)
    checkIfMatch(ifMatch, d.revision)
    const proposalRef = typeof input.proposal_ref === 'string' ? input.proposal_ref : d.proposals.at(-1)?.proposal_ref
    if (!proposalRef) throw conflict('proposal_required', 'A canvas proposal is required before external write-back.')
    const expectedDigest = this.writebackDigest(owner, d, proposalRef)
    const suppliedDigest = typeof input.payload_digest === 'string' ? input.payload_digest : ''
    if (suppliedDigest !== expectedDigest) throw conflict('approval_digest_mismatch', 'Tier 2 approval payload_digest does not match the current canvas proposal.', { current_payload_digest: expectedDigest, current_etag: etagOf(d.revision) })
    if (input.approved !== true && input.approval_digest !== expectedDigest) throw new ControlPlaneApiError(403, 'approval_required', 'Tier 2 approval matching payload_digest is required.', false, 'approve_payload_digest', undefined, { payload_digest: expectedDigest, etag: etagOf(d.revision) })
    const records = this.svc.repo.list<SocialRecord & { kind?: string; doc_ref?: string; idem?: string; payload_digest?: string; result?: unknown }>('writeback', owner, (r) => r.kind === 'writeback' && r.doc_ref === docRef && r.idem === idempotencyKey)
    const prior = records[0]
    if (prior) {
      if (prior.payload_digest !== expectedDigest) throw conflict('idempotency_conflict', 'Same Idempotency-Key used with a different canvas write-back.')
      return { ...(prior.result as Record<string, unknown>), replayed: true }
    }
    const writebackRef = rid('wb')
    const result = { ...this.view(owner, d, false), external_write: { status: 'written', writeback_ref: writebackRef, payload_digest: expectedDigest, etag: etagOf(d.revision), replayed: false } }
    this.svc.repo.put('writeback', { ref: writebackRef, owner_ref: owner, revision: 1, kind: 'writeback', doc_ref: docRef, idem: idempotencyKey, payload_digest: expectedDigest, result, at: this.svc.iso() })
    return result
  }

  decide(owner: string, docRef: string, hunkId: string, input: Record<string, unknown>, ifMatch: string | undefined) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before deciding hunks.');
    const d = this.doc(owner, docRef);
    checkIfMatch(ifMatch, d.revision);
    const h = this.svc.repo.get<Hunk>('hunk', hunkId, owner);
    if (!h || h.doc_ref !== docRef) throw notFound('hunk', hunkId);
    if (h.status !== 'pending') throw conflict('hunk_already_decided', 'Hunk was already decided.');
    const decision = oneOf(input.decision, ['accept', 'reject'] as const, 'decision');
    h.status = decision === 'accept' ? 'accepted' : 'rejected';
    const reason = typeof input.reason === 'string' ? stripSecrets(input.reason).slice(0, 200).trim() : '';
    if (decision === 'reject' && reason) h.reject_reason = reason;
    h.revision++;
    this.svc.repo.put('hunk', h);
    const prop = d.proposals.find((p) => p.proposal_ref === h.proposal_ref)!;
    d.blocks = mergeBlocks(prop.base_blocks, this.hunks(owner, docRef, h.proposal_ref));
    d.revision++;
    this.svc.repo.put('canvas_doc', d);
    const ui_blocks: Array<Record<string, unknown>> = [];
    let rule;
    if (decision === 'reject' && reason) {
      rule = this.taste.propose(owner, { text: `避免：${reason}`, source: 'canvas_reject' });
      ui_blocks.push({ type: 'preference_nudge', rule_id: rule.rule_id, text: rule.text, actions: ['adopt', 'dismiss'] });
    }
    if (decision === 'accept') {
      const bot = this.svc.repo.get<Genome>('genome', h.author_ref, owner);
      if (bot) { bot.career.taste_hits++; bot.revision++; this.svc.repo.put('genome', bot); }
    }
    return { ...this.view(owner, d, false), decided_hunk_id: h.ref, decision, ...(rule ? { taste_rule: rule } : {}), ui_blocks: wireBlocks(ui_blocks) };
  }
}
