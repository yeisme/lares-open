import type { SocialRecord } from './repository.js';
import type { SocialService } from './service.js';
import { checkIfMatch, conflict, invalid, isObj, locked423, notFound, oneOf, REDACTED, rid, str, stripSecrets } from './util.js';

export const TASTE_SOURCES = ['correction', 'manual', 'canvas_reject', 'group_ruling'] as const;
export const TASTE_STATUSES = ['proposed', 'active', 'archived'] as const;

interface Rule extends SocialRecord {
  rule_id: string; text: string; sensitivity: 'private'; source: (typeof TASTE_SOURCES)[number]; status: (typeof TASTE_STATUSES)[number];
  redacted_preview: string; pinax_promotion?: { status: 'proposed' | 'approved' | 'rejected'; proposal_ref?: string };
}

export class TasteBook {
  constructor(private readonly svc: SocialService) {}

  propose(owner: string, input: { text: string; source: (typeof TASTE_SOURCES)[number]; status?: 'proposed' | 'active' }): Rule {
    const id = rid('rule');
    const rule: Rule = {
      ref: id, rule_id: id, owner_ref: owner, revision: 1, text: stripSecrets(input.text).slice(0, 240), sensitivity: 'private', source: input.source,
      status: input.status ?? 'proposed', redacted_preview: '已保护的口味规则',
    };
    return this.svc.repo.put('taste', rule);
  }

  view(r: Rule, locked: boolean) {
    const { ref: _ref, owner_ref: _o, ...rest } = r;
    void _ref; void _o;
    return { schema: 'assistant.taste.v1', ...rest, etag: `"r${r.revision}"`, ...(locked ? { text: '' } : {}) };
  }

  list(owner: string, status?: string) {
    const locked = this.svc.isLocked(owner);
    if (status) oneOf(status, TASTE_STATUSES, 'status');
    return { schema: 'assistant.taste_rules.v1', rules: this.svc.repo.list<Rule>('taste', owner, (r) => !status || r.status === status).map((r) => this.view(r, locked)), locked };
  }

  create(owner: string, input: Record<string, unknown>) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before editing taste rules.');
    const text = str(input.text, 'text', 240);
    const source = input.source === undefined ? 'manual' : oneOf(input.source, TASTE_SOURCES, 'source');
    const status = input.status === undefined ? (source === 'manual' ? 'active' : 'proposed') : oneOf(input.status, ['proposed', 'active'] as const, 'status');
    return this.view(this.propose(owner, { text, source, status }), false);
  }

  patch(owner: string, ref: string, input: Record<string, unknown>, ifMatch?: string) {
    if (this.svc.isLocked(owner)) throw locked423('Device is locked; unlock before editing taste rules.');
    const r = this.svc.repo.get<Rule>('taste', ref, owner);
    if (!r) throw notFound('taste rule', ref);
    if (ifMatch !== undefined) checkIfMatch(ifMatch, r.revision);
    if (input.text !== undefined) r.text = stripSecrets(str(input.text, 'text', 240));
    if (input.status !== undefined) r.status = oneOf(input.status, TASTE_STATUSES, 'status');
    if (input.propose_pinax_promotion === true) {
      if (r.status !== 'active') throw conflict('rule_not_active', 'Only active rules can be proposed for Pinax promotion.');
      r.pinax_promotion = { status: 'proposed', proposal_ref: rid('pinaxprop') };
    } else if (input.propose_pinax_promotion !== undefined && input.propose_pinax_promotion !== false) throw invalid('propose_pinax_promotion must be boolean', { field: 'propose_pinax_promotion' });
    r.revision++;
    this.svc.repo.put('taste', r);
    return this.view(r, false);
  }
}

void REDACTED; void isObj;
