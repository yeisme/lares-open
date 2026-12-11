/**
 * Wire projection for the web/mobile/desktop clients (@pa/contracts social-workos).
 * Pure and additive: backend-native fields are kept; client-named aliases are added so the
 * fail-closed client parsers never fall back to defaults for real data.
 */
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const REASONS = ['turn_cap', 'disagreement', 'over_authority', 'user'];

export function wireBlock(raw: unknown, i = 0): Rec {
  if (!isRec(raw)) return { type: 'unknown', block_id: `blk_${i}` };
  const b: Rec = { ...raw };
  const id = (typeof b.block_id === 'string' && b.block_id) || (typeof b.ruling_ref === 'string' && b.ruling_ref) || (typeof b.proposal_ref === 'string' && b.proposal_ref) || `blk_${i}`;
  b.block_id = id;
  switch (b.type) {
    case 'decision_matrix': {
      b.title = typeof b.title === 'string' && b.title ? b.title : String(b.question ?? '请裁决').slice(0, 80);
      if (typeof b.reason !== 'string' || !REASONS.includes(b.reason)) b.reason = b.ritual === 'debate_summary' ? 'disagreement' : 'user';
      b.options = (Array.isArray(b.options) ? b.options : []).map((o) => {
        const r = isRec(o) ? o : {};
        const cost = r.cost_units ?? r.estimated_cost_units;
        return { ...r, pros: strs(r.pros), cons: strs(r.cons), cost_units: typeof cost === 'number' ? cost : null };
      });
      break;
    }
    case 'quest_plan': {
      b.title = typeof b.title === 'string' && b.title ? b.title : String(b.goal ?? '任务拆分').slice(0, 80);
      const qs = Array.isArray(b.quests) ? b.quests.filter(isRec) : [];
      const ids = qs.map((q, n) => String(q.quest_id ?? q.quest_ref ?? `q_${n}`));
      b.quests = qs.map((q, n) => ({
        ...q, quest_id: ids[n], title: String(q.title ?? ''),
        depends_on: n > 0 && Array.isArray(q.depends_on) && q.depends_on.length ? [ids[n - 1]!] : [],
        ...(typeof q.assignee_ref === 'string' && q.assignee_ref ? { claimed_by: q.assignee_ref } : {}),
        state: q.claim_status === 'claimed' || q.claim_status === 'done' ? q.claim_status : 'open',
      }));
      break;
    }
    case 'standup_digest':
      b.title = typeof b.title === 'string' && b.title ? b.title : '站会摘要';
      b.done = strs(b.done ?? b.done_yesterday); b.in_progress = strs(b.in_progress); b.blocked = strs(b.blocked);
      break;
    case 'diff_proposal':
      b.title = typeof b.title === 'string' && b.title ? b.title : '改写提案';
      b.target_ref = typeof b.target_ref === 'string' && b.target_ref ? b.target_ref : 'canvas';
      b.revision = typeof b.revision === 'number' ? b.revision : 0;
      b.hunks = Array.isArray(b.hunks) ? b.hunks : [];
      break;
    case 'preference_nudge':
      b.title = typeof b.title === 'string' && b.title ? b.title : '偏好记录';
      b.rule_text = String(b.rule_text ?? b.text ?? '');
      b.evidence_hunk_ids = strs(b.evidence_hunk_ids);
      if (typeof b.rule_id === 'string') b.proposed_rule_id = b.rule_id;
      break;
    default:
      if (typeof b.title !== 'string') b.title = typeof b.type === 'string' ? b.type : '卡片';
  }
  return b;
}
export const wireBlocks = (v: unknown): Rec[] => (Array.isArray(v) ? v.map((b, i) => wireBlock(b, i)) : []);

/** Backend activity -> client StageActivity enum. */
export function clientActivity(activity: string, lounge?: unknown): string {
  switch (activity) {
    case 'working': return 'typing';
    case 'discussing': return 'talking';
    case 'needs_you': return 'holding_sign';
    case 'archive': return 'archiving';
    case 'off_duty': return 'napping';
    case 'blocked': case 'unknown': return 'reconciling';
    case 'idle': return isRec(lounge) && lounge.coffee_machine ? 'coffee' : 'idle';
    default: return 'idle';
  }
}

export function stageActors(seats: Rec[]): Rec[] {
  const perZone = new Map<string, number>();
  return seats.map((s) => {
    const zone = String(s.zone);
    const index = perZone.get(zone) ?? 0;
    perZone.set(zone, index + 1);
    const bubble = isRec(s.bubble) ? s.bubble : undefined;
    return {
      bot_ref: s.bot_ref, zone, activity: clientActivity(String(s.activity), s.lounge),
      ...(bubble ? { bubble: { text: (typeof bubble.text === 'string' && bubble.text) || (typeof bubble.redacted_preview === 'string' ? bubble.redacted_preview : ''), ...(typeof bubble.redacted_preview === 'string' ? { redacted_preview: bubble.redacted_preview } : {}), sensitivity: 'private' } } : {}),
      seat: { zone, index },
    };
  });
}
