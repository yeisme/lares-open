import type { Genome } from './genome.js';
import type { SocialRecord } from './repository.js';
import type { SocialService } from './service.js';
import { clamp, conflict, hasSecret, invalid, isObj, locked423, notFound, oneOf, rid, str } from './util.js';

export const MISSION_VIEWS = ['kanban', 'dag', 'timebox'] as const;
export const MISSION_STATES = ['open', 'in_progress', 'blocked', 'done'] as const;
const EXTERNAL_SCOPES = ['external_write', 'send_message', 'payment', 'publish', 'delete', 'tier2'];

interface Mission extends SocialRecord {
  mission_id: string; title: string; accountable_ref: 'me'; contributors: Array<{ ref: string; kind: 'bot' | 'human'; role: string }>;
  view: (typeof MISSION_VIEWS)[number]; state: (typeof MISSION_STATES)[number]; deps: string[]; unknown_outcome: boolean;
  require_verifier?: boolean;
  verification?: { receipt_ref: string; verdict: 'verified' | 'rework' | 'needs_human'; reviewer_ref: string; round: number; failed: string[]; at: string };
  completion_evidence?: { summary: string; artifact_ref?: string; source_ref?: string; link?: string; note?: string; checklist_confirmed: true; at: string }; lease_ref?: string;
}
interface Lease extends SocialRecord { lease_ref: string; expires_at: string; max_uses: number; used: number; tier: 1; killed: boolean; scope: string }

export class MissionBook {
  constructor(private readonly svc: SocialService) {}

  private view(m: Mission, locked: boolean) {
    const { ref: _r, owner_ref: _o, ...rest } = m;
    void _r; void _o;
    const lease = m.lease_ref ? this.svc.repo.get<Lease>('lease', m.lease_ref, m.owner_ref) : undefined;
    return {
      schema: 'assistant.mission.v1', ...rest, ...(locked ? { title: '', redacted_preview: '已保护（锁屏）' } : {}),
      ...(lease ? { lease: this.leaseView(lease) } : {}), ...(m.unknown_outcome ? { actions: ['reconcile'] } : {}),
    };
  }

  list(owner: string) {
    const locked = this.svc.isLocked(owner);
    return { schema: 'assistant.missions.v1', missions: this.svc.repo.list<Mission>('mission', owner).map((m) => this.view(m, locked)), locked };
  }

  create(owner: string, input: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before creating a mission.');
    if (input.accountable_ref !== undefined && input.accountable_ref !== 'me') throw invalid("accountable_ref must be 'me'; delegation never transfers accountability", { field: 'accountable_ref' });
    const title = str(input.title, 'title', 100);
    const contributors = (Array.isArray(input.contributors) ? input.contributors : []).slice(0, 16).map((c) => {
      if (!isObj(c) || typeof c.ref !== 'string') throw invalid('invalid contributor', { field: 'contributors' });
      const kind = oneOf(c.kind ?? 'bot', ['bot', 'human'] as const, 'contributors.kind');
      if (kind === 'bot' && !this.svc.repo.get<Genome>('genome', c.ref, owner)) throw invalid(`Unknown bot contributor ${c.ref}`, { field: 'contributors' });
      return { ref: c.ref, kind, role: typeof c.role === 'string' ? c.role.slice(0, 40) : 'contributor' };
    });
    const id = rid('mission');
    const m: Mission = {
      ref: id, mission_id: id, owner_ref: owner, revision: 1, title, accountable_ref: 'me', contributors,
      view: input.view === undefined ? 'kanban' : oneOf(input.view, MISSION_VIEWS, 'view'), state: 'open',
      deps: Array.isArray(input.deps) ? input.deps.filter((d): d is string => typeof d === 'string').slice(0, 20) : [], unknown_outcome: false,
      ...(input.require_verifier === true ? { require_verifier: true } : {}),
      ...(typeof input.lease_ref === 'string' ? { lease_ref: input.lease_ref } : {}),
    };
    this.svc.repo.put('mission', m);
    return this.view(m, false);
  }

  private get(owner: string, ref: string): Mission {
    const m = this.svc.repo.get<Mission>('mission', ref, owner);
    if (!m) throw notFound('mission', ref);
    return m;
  }

  patch(owner: string, ref: string, input: Record<string, unknown>) {
    const m = this.get(owner, ref);
    if (input.accountable_ref !== undefined && input.accountable_ref !== 'me') throw invalid("accountable_ref must be 'me'", { field: 'accountable_ref' });
    if (input.state !== undefined) {
      const st = oneOf(input.state, MISSION_STATES, 'state');
      if (st === 'done') throw conflict('completion_evidence_required', 'Use POST /v1/missions/:ref/complete with CompletionEvidence.');
      m.state = st;
    }
    if (input.view !== undefined) m.view = oneOf(input.view, MISSION_VIEWS, 'view');
    m.revision++;
    this.svc.repo.put('mission', m);
    return this.view(m, this.svc.isLocked(owner));
  }

  /** A run outcome we cannot confirm: the mission can only be reconciled, never retried or completed. */
  markUnknown(owner: string, ref: string) {
    const m = this.get(owner, ref);
    m.unknown_outcome = true; m.state = 'blocked'; m.revision++;
    this.svc.repo.put('mission', m);
    return this.view(m, false);
  }
  reconcile(owner: string, ref: string) {
    const m = this.get(owner, ref);
    if (!m.unknown_outcome) throw conflict('nothing_to_reconcile', 'Mission has no unknown outcome.');
    m.unknown_outcome = false; m.state = 'in_progress'; m.revision++;
    this.svc.repo.put('mission', m);
    return this.view(m, false);
  }

  attachVerification(owner: string, ref: string, v: NonNullable<Mission['verification']>) {
    const m = this.get(owner, ref);
    if (m.unknown_outcome) throw conflict('reconcile_required', 'Outcome is unknown; reconcile before verifying.', { actions: ['reconcile'] });
    m.verification = v;
    if (v.verdict === 'needs_human') m.state = 'blocked';
    else if (v.verdict === 'rework' && m.state === 'open') m.state = 'in_progress';
    m.revision++;
    this.svc.repo.put('mission', m);
    return this.view(m, false);
  }

  complete(owner: string, ref: string, input: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before completing a mission.');
    const m = this.get(owner, ref);
    if (m.unknown_outcome) throw conflict('reconcile_required', 'Outcome is unknown; reconcile before completing.', { actions: ['reconcile'] });
    if (m.require_verifier && m.verification?.verdict !== 'verified') {
      throw conflict('verifier_stamp_required', 'Mission requires an independent verified stamp before completion.', {
        verdict: m.verification?.verdict ?? 'unverified',
      });
    }
    const ev = isObj(input.evidence) ? input.evidence : undefined;
    const clip = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    const artifact = clip(ev?.artifact_ref ?? ev?.source_ref, 200);
    const link = clip(ev?.link, 500);
    const note = clip(ev?.note ?? ev?.summary, 500);
    if (!artifact && !link && !note) throw conflict('completion_evidence_required', 'A mission can only complete with explicit CompletionEvidence: an artifact ref, a link, or a note.');
    if (link && !/^https?:\/\/[^\s]+$/i.test(link)) throw invalid('evidence.link must be an http(s) URL', { field: 'evidence.link' });
    if (hasSecret([artifact, link, note])) throw invalid('Evidence contains secret-like strings.', { reason: 'secret_detected' });
    if (ev?.checklist_confirmed !== true) throw conflict('completion_checklist_required', 'Confirm the completion checklist before marking the mission done.');
    if (m.state === 'done') throw conflict('already_completed', 'Mission already completed.');
    m.completion_evidence = {
      summary: note || artifact || link, ...(artifact ? { artifact_ref: artifact, source_ref: artifact } : {}), ...(link ? { link } : {}), ...(note ? { note } : {}),
      checklist_confirmed: true, at: this.svc.iso(),
    };
    m.state = 'done'; m.revision++;
    this.svc.repo.put('mission', m);
    const accepted = input.first_pass_accepted !== false;
    for (const c of m.contributors) if (c.kind === 'bot') this.svc.recordQuestOutcome(owner, c.ref, accepted);
    return this.view(m, false);
  }

  // ---- Tier 1 session approval leases
  private status(l: Lease): 'active' | 'killed' | 'expired' | 'exhausted' {
    if (l.killed) return 'killed';
    if (Date.parse(l.expires_at) <= this.svc.now().getTime()) return 'expired';
    if (l.used >= l.max_uses) return 'exhausted';
    return 'active';
  }
  leaseView(l: Lease) {
    return { lease_ref: l.lease_ref, expires_at: l.expires_at, max_uses: l.max_uses, used: l.used, tier: 1 as const, killed: l.killed, status: this.status(l), scope: l.scope };
  }
  createLease(owner: string, input: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before granting a lease.');
    if (input.tier !== undefined && input.tier !== 1) throw invalid('Only Tier 1 leases exist; Tier 2 always needs a payload_digest approval', { field: 'tier' });
    const scope = typeof input.scope === 'string' ? input.scope : 'local_read_propose';
    if (EXTERNAL_SCOPES.includes(scope)) throw invalid('Leases cannot cover external or Tier 2 actions', { field: 'scope' });
    const ttl = clamp(input.ttl_seconds, 60, 4 * 3600, 1800);
    const id = rid('lease');
    const l: Lease = { ref: id, lease_ref: id, owner_ref: owner, revision: 1, expires_at: new Date(this.svc.now().getTime() + ttl * 1000).toISOString(), max_uses: clamp(input.max_uses, 1, 50, 5), used: 0, tier: 1, killed: false, scope };
    this.svc.repo.put('lease', l);
    return this.leaseView(l);
  }
  listLeases(owner: string) { return { schema: 'assistant.leases.v1', leases: this.svc.repo.list<Lease>('lease', owner).map((l) => this.leaseView(l)) }; }
  useLease(owner: string, ref: string) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked.');
    const l = this.svc.repo.get<Lease>('lease', ref, owner);
    if (!l) throw notFound('lease', ref);
    const st = this.status(l);
    if (st !== 'active') throw conflict(`lease_${st}`, `Lease is ${st}; request a new approval.`, { status: st });
    l.used++; l.revision++;
    this.svc.repo.put('lease', l);
    return this.leaseView(l);
  }
  kill(owner: string, input: Record<string, unknown>) {
    const targets = this.svc.repo.list<Lease>('lease', owner, (l) => !l.killed && (typeof input.lease_ref !== 'string' || l.lease_ref === input.lease_ref));
    if (typeof input.lease_ref === 'string' && !targets.length && !this.svc.repo.get('lease', input.lease_ref, owner)) throw notFound('lease', input.lease_ref);
    for (const l of targets) { l.killed = true; l.revision++; this.svc.repo.put('lease', l); }
    return { schema: 'assistant.lease_kill.v1', killed: targets.length, lease_refs: targets.map((l) => l.lease_ref) };
  }
}
