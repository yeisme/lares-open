import { FLAVOR, type BlueprintManifest } from './market-seed.js';
import { MEMORY_SCOPES, MODEL_TIERS, OVER_BUDGET_POLICIES, RANKS, RUNTIME_REFS, SOUL_ARCHETYPES, STATION_PROPS, TONES } from './market-seed.js';
import { validateAppearance } from './market.js';
import { hasSecret, invalid, isObj, oneOf } from './util.js';
import type { SocialRecord } from './repository.js';

export type Rank = (typeof RANKS)[number];
export type Activity = 'idle' | 'working' | 'discussing' | 'needs_you' | 'blocked' | 'unknown' | 'archive' | 'off_duty';

export interface Genome extends SocialRecord {
  space_ref: string;
  schema: 'assistant.bot_genome.v1';
  name: string;
  blueprint_ref?: string;
  appearance: Record<string, unknown> & { station_prop: string; state: 'idle' | 'discussing' | 'off_duty' | 'working' };
  soul: { archetype: string; tone: string; motto: string; redlines: string[] };
  charter: { space_ref: string; department?: string; role_title: string; reports_to: { kind: 'me' | 'bot'; ref?: string }; deliverable_contract?: string };
  loadout: { runtime_ref: string; model_tier: string; skill_refs: string[]; mcp_tool_scopes: string[]; connector_refs: string[] };
  compensation_guard: { daily_budget_units: number; spent_today_units: number; spent_day: string; autonomy_ceiling: 0 | 1 | 2; over_budget_policy: string };
  career: { memory_scopes: string[]; completed_quests: number; first_pass_accept_rate: number; accepted_first_pass: number; taste_hits: number; rank: Rank; lead_eligible: boolean; max_concurrency: number };
  duty: 'on' | 'off_duty';
  /** One-off extra allowance for a single day (never carries over); keys are Idempotency-Key -> payload digest. */
  overtime?: { day: string; units: number; grants: Record<string, string> };
  activity: Activity;
  promotion_proposal?: { proposal_ref: string; from_rank: Rank; to_rank: Rank; created_at: string; status: 'pending' };
}

const THRESHOLDS: Record<Rank, { quests: number; rate: number } | undefined> = {
  L1_intern: { quests: 3, rate: 0.7 },
  L2_specialist: { quests: 8, rate: 0.8 },
  L3_senior: { quests: 15, rate: 0.85 },
  L4_lead: undefined,
};

export function nextRank(rank: Rank): Rank | undefined {
  return RANKS[RANKS.indexOf(rank) + 1];
}

/** Server-owned: recompute whether a PromotionProposal should exist. */
export function evaluatePromotion(g: Genome, nowIso: string): void {
  const th = THRESHOLDS[g.career.rank];
  const next = nextRank(g.career.rank);
  if (g.promotion_proposal || !th || !next) return;
  if (g.career.completed_quests >= th.quests && g.career.first_pass_accept_rate >= th.rate) {
    g.promotion_proposal = { proposal_ref: `promo_${g.ref}_${next}`, from_rank: g.career.rank, to_rank: next, created_at: nowIso, status: 'pending' };
  }
}

export function genomeFromBlueprint(bp: BlueprintManifest, owner: string, spaceRef: string, botRef: string, budget?: number): Genome {
  const fl = FLAVOR.get(bp.blueprint_id);
  const tierBudget = bp.model_tier === 'deep_reasoning' ? 60 : bp.model_tier === 'balanced_work' ? 40 : 20;
  return {
    ref: botRef,
    owner_ref: owner,
    space_ref: spaceRef,
    revision: 1,
    schema: 'assistant.bot_genome.v1',
    name: bp.name,
    blueprint_ref: bp.blueprint_id,
    appearance: { ...(bp.appearance ?? {}), station_prop: bp.station_prop, state: 'idle' },
    soul: { archetype: bp.archetype, tone: bp.tone, motto: fl?.motto ?? '', redlines: fl ? [fl.redline] : [] },
    charter: { space_ref: spaceRef, role_title: bp.role_title, reports_to: { kind: 'me' } },
    loadout: { runtime_ref: 'rt_pa_native', model_tier: bp.model_tier, skill_refs: [...bp.skill_refs], mcp_tool_scopes: [...bp.mcp_tool_scopes], connector_refs: [...bp.connector_refs] },
    compensation_guard: { daily_budget_units: budget ?? tierBudget, spent_today_units: 0, spent_day: '', autonomy_ceiling: bp.permissions.includes('propose_writes') ? 1 : 0, over_budget_policy: 'pause_and_ask' },
    career: { memory_scopes: ['bot_private', 'team_shared', 'space_board'], completed_quests: 0, first_pass_accept_rate: 0, accepted_first_pass: 0, taste_hits: 0, rank: 'L1_intern', lead_eligible: false, max_concurrency: 1 },
    duty: 'on',
    activity: 'idle',
  };
}

/** Strict PATCH: only owner-editable sections; unknown keys/enums fail closed. career/spent/rank are server-owned. */
export function applyGenomePatch(g: Genome, patch: unknown): void {
  if (!isObj(patch)) throw invalid('Body must be an object');
  if (hasSecret(patch)) throw invalid('Patch contains secret-like strings.', { reason: 'secret_detected' });
  const allowed = new Set(['appearance', 'soul', 'charter', 'loadout', 'compensation_guard']);
  for (const k of Object.keys(patch)) if (!allowed.has(k)) throw invalid(`Field not editable: ${k}`, { field: k });
  if (patch.appearance !== undefined) {
    const a = validateAppearance(patch.appearance);
    if (a.station_prop !== undefined) oneOf(a.station_prop, STATION_PROPS, 'appearance.station_prop');
    if (a.state !== undefined) oneOf(a.state, ['idle', 'discussing', 'off_duty', 'working'] as const, 'appearance.state');
    g.appearance = { ...g.appearance, ...a } as Genome['appearance'];
  }
  if (isObj(patch.soul)) {
    const s = patch.soul;
    if (s.archetype !== undefined) g.soul.archetype = oneOf(s.archetype, SOUL_ARCHETYPES, 'soul.archetype');
    if (s.tone !== undefined) g.soul.tone = oneOf(s.tone, TONES, 'soul.tone');
    if (s.motto !== undefined) {
      if (typeof s.motto !== 'string' || s.motto.length > 80) throw invalid('motto <= 80 chars', { field: 'soul.motto' });
      g.soul.motto = s.motto;
    }
    if (s.redlines !== undefined) {
      if (!Array.isArray(s.redlines) || s.redlines.length > 6 || s.redlines.some((r) => typeof r !== 'string' || r.length > 120)) throw invalid('redlines: <=6 strings', { field: 'soul.redlines' });
      g.soul.redlines = s.redlines as string[];
    }
  } else if (patch.soul !== undefined) throw invalid('soul must be an object', { field: 'soul' });
  if (isObj(patch.charter)) {
    const c = patch.charter;
    if (c.role_title !== undefined) { if (typeof c.role_title !== 'string' || !c.role_title || c.role_title.length > 80) throw invalid('role_title', { field: 'charter.role_title' }); g.charter.role_title = c.role_title; }
    if (c.department !== undefined) { if (typeof c.department !== 'string' || c.department.length > 60) throw invalid('department', { field: 'charter.department' }); g.charter.department = c.department; }
    if (c.deliverable_contract !== undefined) { if (typeof c.deliverable_contract !== 'string' || c.deliverable_contract.length > 400) throw invalid('deliverable_contract', { field: 'charter.deliverable_contract' }); g.charter.deliverable_contract = c.deliverable_contract; }
    if (c.reports_to !== undefined) {
      if (!isObj(c.reports_to)) throw invalid('reports_to', { field: 'charter.reports_to' });
      const kind = oneOf(c.reports_to.kind, ['me', 'bot'] as const, 'charter.reports_to.kind');
      g.charter.reports_to = kind === 'me' ? { kind } : { kind, ref: typeof c.reports_to.ref === 'string' ? c.reports_to.ref : (() => { throw invalid('reports_to.ref required for bot', { field: 'charter.reports_to.ref' }); })() };
    }
    if (c.space_ref !== undefined && c.space_ref !== g.space_ref) throw invalid('space_ref is immutable', { field: 'charter.space_ref' });
  } else if (patch.charter !== undefined) throw invalid('charter must be an object', { field: 'charter' });
  if (isObj(patch.loadout)) {
    const l = patch.loadout;
    if (l.runtime_ref !== undefined) g.loadout.runtime_ref = oneOf(l.runtime_ref, RUNTIME_REFS, 'loadout.runtime_ref');
    if (l.model_tier !== undefined) g.loadout.model_tier = oneOf(l.model_tier, MODEL_TIERS, 'loadout.model_tier');
    for (const f of ['skill_refs', 'mcp_tool_scopes', 'connector_refs'] as const) {
      if (l[f] !== undefined) {
        if (!Array.isArray(l[f]) || (l[f] as unknown[]).some((x) => typeof x !== 'string')) throw invalid(`${f} must be string[]`, { field: `loadout.${f}` });
        g.loadout[f] = l[f] as string[];
      }
    }
  } else if (patch.loadout !== undefined) throw invalid('loadout must be an object', { field: 'loadout' });
  if (isObj(patch.compensation_guard)) {
    const c = patch.compensation_guard;
    for (const k of Object.keys(c)) if (!['daily_budget_units', 'autonomy_ceiling', 'over_budget_policy'].includes(k)) throw invalid(`Field not editable: compensation_guard.${k}`, { field: k });
    if (c.daily_budget_units !== undefined) { if (typeof c.daily_budget_units !== 'number' || c.daily_budget_units < 0 || c.daily_budget_units > 10000) throw invalid('daily_budget_units 0..10000', { field: 'compensation_guard.daily_budget_units' }); g.compensation_guard.daily_budget_units = c.daily_budget_units; }
    if (c.autonomy_ceiling !== undefined) { if (c.autonomy_ceiling !== 0 && c.autonomy_ceiling !== 1 && c.autonomy_ceiling !== 2) throw invalid('autonomy_ceiling 0|1|2', { field: 'compensation_guard.autonomy_ceiling' }); g.compensation_guard.autonomy_ceiling = c.autonomy_ceiling; }
    if (c.over_budget_policy !== undefined) g.compensation_guard.over_budget_policy = oneOf(c.over_budget_policy, OVER_BUDGET_POLICIES, 'compensation_guard.over_budget_policy');
  } else if (patch.compensation_guard !== undefined) throw invalid('compensation_guard must be an object', { field: 'compensation_guard' });
  void MEMORY_SCOPES;
}
