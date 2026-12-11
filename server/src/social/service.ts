import type { Bounty, GroupThread as Group, OrgSpace as Space } from '../teams/group-thread.js';
import { ControlPlaneApiError } from '../errors.js';
import { applyGenomePatch, evaluatePromotion, genomeFromBlueprint, type Activity, type Genome } from './genome.js';
import { BLUEPRINTS, DEFAULT_GROUPS, DEFAULT_ROSTER, FLAVOR, ORG_PACKS, SPACE_ARCHETYPES, blueprintByRef, connectorsOf, packByRef, type BlueprintManifest, type OrgPackManifest, type SpaceArchetype } from './market-seed.js';
import { tryout, validateBlueprint, validateOrgPack } from './market.js';
import { SocialRepository, type SocialRecord } from './repository.js';
import { admitFact, buildContextPack, factsForPrompt, resolveContestedFact, type ContextPack, type MemoryFact, type MemoryFactStatus } from './memory-graph.js';
import { rulesChooser, type Chooser } from './router.js';
import { stageActors, wireBlocks } from './wire.js';
import { checkIfMatch, clamp, conflict, etagOf, hasSecret, invalid, isObj, locked423, notFound, oneOf, REDACTED, rid, sha256, slug, str } from './util.js';

export type SocialTopic = 'stage' | 'group' | 'space' | 'genome' | 'canvas' | 'mission' | 'market';
export interface SocialChange { topic: SocialTopic; space_ref?: string; group_ref?: string; ref?: string }
/** A responder returns text, or text now plus a pending live completion that settles later with actual units. */
export type ResponderOutput = string | { text: string; pending: Promise<{ text: string; actual_units?: number }> };

export type { Bid, Bounty, GroupThread, GroupThread as Group, Message, OrgSpace, OrgSpace as Space } from '../teams/group-thread.js';
export interface MemoryItem extends SocialRecord { space_ref: string; domain: 'personal' | 'space_board' | 'team_shared' | 'bot_private'; family: string; bot_ref?: string; text: string }

const SKINS: Record<SpaceArchetype, { skin: string; panels: string[] }> = {
  company: { skin: 'modern_office', panels: ['okr_tree', 'token_pnl', 'sop_handoff_pipeline'] },
  family: { skin: 'warm_living_room', panels: ['fridge_notes', 'care_calendar', 'privacy_tiers'] },
  town: { skin: 'creative_street', panels: ['bounty_board'] },
};
export const ZONES = ['work_desks', 'roundtable', 'needs_you_counter', 'archive_shelf', 'cozy_lounge', 'reconcile_bay'] as const;

export class SocialService {
  readonly repo = new SocialRepository();
  now: () => Date = () => new Date();
  /** Deterministic local responder seam; replaced by a runtime adapter later. Never calls paid models by default. */
  responder: (input: { bot: Genome; role: string; topic: string }) => ResponderOutput = ({ bot, role, topic }) =>
    `[${bot.charter.role_title}/${role}] ${topic.slice(0, 48)}`;
  isLocked: (owner: string) => boolean = () => false;
  /** Set by socialHub(control): refs-only change notification (never message text). */
  onChanged: (owner: string, ev: SocialChange) => void = () => {};
  /** Router seam for group mode `auto`; default is rules, a small model may replace it. */
  chooser: Chooser = rulesChooser;
  /** In-flight budget reservations: `${owner}|${botRef}` and `${owner}|${spaceRef}` -> units. */
  readonly reserved = new Map<string, number>();

  today(): string { return this.now().toISOString().slice(0, 10); }
  iso(): string { return this.now().toISOString(); }

  // ---------- spaces ----------
  listSpaces(owner: string): Space[] { return this.repo.list<Space>('space', owner); }
  space(owner: string, ref: string): Space {
    const s = this.repo.get<Space>('space', ref, owner);
    if (!s) throw notFound('space', ref);
    return s;
  }
  genomes(owner: string, spaceRef: string): Genome[] { return this.repo.list<Genome>('genome', owner, (g) => g.space_ref === spaceRef); }
  groups(owner: string, spaceRef: string): Group[] { return this.repo.list<Group>('group', owner, (g) => g.space_ref === spaceRef); }

  createSpace(owner: string, input: Record<string, unknown>, extra?: { roster?: string[]; groups?: Array<{ name: string; members: 'all' | string[] }>; pack_ref?: string; resolve?: (ref: string) => BlueprintManifest | undefined; daily_budget_units?: number }): Space {
    const archetype = oneOf(input.archetype, SPACE_ARCHETYPES, 'archetype');
    const name = input.name === undefined ? ({ company: '我的公司', family: '我的家庭', town: '我的小镇' } as const)[archetype] : str(input.name, 'name', 60);
    if (hasSecret(input)) throw invalid('Request contains secret-like strings.', { reason: 'secret_detected' });
    let packRef = typeof input.org_pack_ref === 'string' ? input.org_pack_ref : typeof input.pack_id === 'string' ? input.pack_id : extra?.pack_ref;
    let roster = extra?.roster; let groups = extra?.groups;
    if (!roster) {
      if (packRef) {
        const pack = packByRef(packRef);
        if (!pack) throw invalid('Unknown org_pack_ref', { field: 'org_pack_ref' });
        if (pack.archetype !== archetype) throw invalid('Pack archetype does not match space archetype', { field: 'org_pack_ref' });
        roster = pack.blueprint_refs; groups = pack.group_names.map((n) => ({ name: n, members: 'all' as const }));
      } else { roster = DEFAULT_ROSTER[archetype]; groups = DEFAULT_GROUPS[archetype]; packRef = undefined; }
    }
    const spaceRef = rid('space');
    const sk = SKINS[archetype];
    const space: Space = {
      ref: spaceRef, space_ref: spaceRef, owner_ref: owner, revision: 1, name, archetype, ...(packRef ? { pack_ref: packRef } : {}),
      token_budget_pool: { total_units: 1000, spent_units: 0 }, daily_serendipity_budget_units: 1,
      stage_skin: sk.skin, panels: sk.panels, bot_refs: [], group_refs: [],
      ...(archetype === 'town' ? { bounties: [{ bounty_id: rid('bty'), title: '为新短剧找一个视觉工坊', status: 'open' as const, bids: [] }] } : {}),
    };
    const bots: Genome[] = [];
    for (const bpRef of roster) {
      const bp = blueprintByRef(bpRef) ?? extra?.resolve?.(bpRef);
      if (!bp) throw invalid(`Unknown blueprint ${bpRef}`, { field: 'roster' });
      const g = genomeFromBlueprint(bp, owner, spaceRef, `bot_${spaceRef.slice(6)}_${slug(bpRef.replace(/^bp_/, ''))}`, extra?.daily_budget_units);
      bots.push(g);
    }
    // First rostered bot with strategist/executive archetype is lead, else the first.
    const byBp = new Map(bots.map((b) => [b.blueprint_ref!, b]));
    void FLAVOR;
    for (const g of bots) { this.repo.put('genome', g); space.bot_refs.push(g.ref); }
    for (const gs of groups ?? []) {
      const members = gs.members === 'all' ? bots : gs.members.map((m) => byBp.get(m)).filter((x): x is Genome => !!x);
      if (!members.length) continue;
      const leadBot = members.find((m) => m.soul.archetype === 'strategist') ?? members[0]!;
      const grp: Group = { ref: rid('grp'), owner_ref: owner, space_ref: spaceRef, revision: 1, name: gs.name, member_bot_refs: members.map((m) => m.ref), lead_bot_ref: leadBot.ref, mode: 'lead_moderated', messages: [], roundtable: [], completed_turns: 0 };
      this.repo.put('group', grp);
      this.repo.put('orch', this.newOrch(owner, grp.ref));
      space.group_refs.push(grp.ref);
    }
    this.repo.put('space', space);
    if (archetype === 'family') this.seedFamilyMemory(owner, space);
    return space;
  }

  private seedFamilyMemory(owner: string, space: Space) {
    const seeds: Array<[MemoryItem['domain'], string, string]> = [
      ['personal', 'health', '体检提醒：下月复查血压'],
      ['personal', 'ledger', '家庭账本：房贷月供与储蓄目标'],
      ['space_board', 'fridge_notes', '冰箱贴：周六全家大扫除'],
    ];
    for (const [domain, family, text] of seeds) this.addMemory(owner, space.ref, { domain, family, text });
  }

  patchSpace(owner: string, ref: string, input: Record<string, unknown>, ifMatch?: string): Space {
    const s = this.space(owner, ref);
    if (ifMatch !== undefined) checkIfMatch(ifMatch, s.revision);
    if (input.name !== undefined) s.name = str(input.name, 'name', 60);
    if (input.serendipity_enabled !== undefined) {
      if (typeof input.serendipity_enabled !== 'boolean') throw invalid('serendipity_enabled must be a boolean', { field: 'serendipity_enabled' });
      s.serendipity_enabled = input.serendipity_enabled;
    }
    if (input.daily_serendipity_budget_units !== undefined) s.daily_serendipity_budget_units = clamp(input.daily_serendipity_budget_units, 0, 10, 1);
    if (input.token_budget_pool_units !== undefined) s.token_budget_pool.total_units = clamp(input.token_budget_pool_units, 0, 1_000_000, 1000);
    s.revision++;
    return this.repo.put('space', s);
  }

  snapshot(owner: string, spaceRef: string, opts: { reducedMotion?: boolean } = {}) {
    const space = this.space(owner, spaceRef);
    const locked = this.isLocked(owner);
    const groups = this.groups(owner, spaceRef).map((g) => this.groupView(owner, g, locked));
    const facts = this.temporalRecords(owner, spaceRef);
    return {
      schema: 'assistant.social_org.v1',
      space: this.spaceView(owner, space, locked),
      roster: this.genomes(owner, spaceRef).map((g) => this.genomeView(g, locked)),
      groups,
      stage: this.stage(owner, spaceRef, opts),
      budget: this.budget(owner, space),
      intelligence_v3: {
        active_fact_count: facts.filter((f) => f.status === 'active').length,
        contested_fact_count: facts.filter((f) => f.status === 'contested').length,
        chemistry: locked ? [] : this.colleagueChemistry(owner, spaceRef),
      },
      locked,
    };
  }

  budget(owner: string, space: Space) {
    const gs = this.genomes(owner, space.ref);
    return {
      pool: space.token_budget_pool,
      remaining_units: space.token_budget_pool.total_units - space.token_budget_pool.spent_units,
      daily_serendipity_budget_units: space.daily_serendipity_budget_units,
      bots: gs.map((g) => ({ bot_ref: g.ref, daily_budget_units: g.compensation_guard.daily_budget_units, spent_today_units: this.spentToday(g), duty: g.duty })),
    };
  }

  genomeView(g: Genome, locked: boolean) {
    const v = { ...g, bot_ref: g.ref } as Record<string, unknown>;
    if (locked) { v.soul = { archetype: g.soul.archetype, tone: g.soul.tone, motto: '', redlines: [] }; v.redacted_preview = REDACTED; }
    return v;
  }
  groupView(owner: string, g: Group, locked: boolean) {
    const orch = this.orch(owner, g.ref);
    const messages = g.messages.map((m) => (locked ? { ...m, message_id: m.message_ref, text: '', blocks: [], redacted_preview: REDACTED } : { ...m, message_id: m.message_ref, blocks: wireBlocks(m.blocks) }));
    return { ...g, messages, orchestration: locked ? { ...orch, state: orch.status === 'running' ? 'members_answering' : orch.status, auto_turn_count: orch.consecutive_bot_turns, pending_ruling: orch.pending_ruling ? { ruling_ref: orch.pending_ruling.ruling_ref, redacted_preview: REDACTED } : undefined } : { ...orch, state: orch.status === 'running' ? 'members_answering' : orch.status, auto_turn_count: orch.consecutive_bot_turns } };
  }

  // ---------- genome ----------
  genome(owner: string, botRef: string): Genome {
    const g = this.repo.get<Genome>('genome', botRef, owner);
    if (!g) throw notFound('bot genome', botRef);
    return g;
  }
  patchGenome(owner: string, botRef: string, patch: unknown, ifMatch: string | undefined): Genome {
    const g = this.genome(owner, botRef);
    checkIfMatch(ifMatch, g.revision);
    const draft = structuredClone(g);
    applyGenomePatch(draft, patch);
    draft.revision = g.revision + 1;
    return this.repo.put('genome', draft);
  }
  approvePromotion(owner: string, botRef: string): Genome {
    const g = this.genome(owner, botRef);
    const p = g.promotion_proposal;
    if (!p) throw conflict('no_promotion_proposal', 'No promotion proposal exists for this bot.');
    g.career.rank = p.to_rank;
    g.career.lead_eligible = true;
    g.career.max_concurrency += 1;
    delete g.promotion_proposal;
    g.revision++;
    evaluatePromotion(g, this.iso());
    return this.repo.put('genome', g);
  }
  /** Server-owned career update (mission completion, accepted hunks, ...). */
  recordQuestOutcome(owner: string, botRef: string, firstPassAccepted: boolean): Genome {
    const g = this.genome(owner, botRef);
    const c = g.career;
    c.completed_quests++;
    if (firstPassAccepted) c.accepted_first_pass++;
    c.first_pass_accept_rate = Math.round((c.accepted_first_pass / c.completed_quests) * 1000) / 1000;
    evaluatePromotion(g, this.iso());
    g.revision++;
    return this.repo.put('genome', g);
  }
  setActivity(owner: string, botRef: string, activity: Activity): Genome {
    const g = this.genome(owner, botRef);
    g.activity = activity; g.revision++;
    return this.repo.put('genome', g);
  }
  reconcileBot(owner: string, botRef: string): Genome {
    const g = this.genome(owner, botRef);
    if (g.activity !== 'unknown') throw conflict('nothing_to_reconcile', 'Bot is not in an unknown state.');
    g.activity = 'idle'; g.revision++;
    return this.repo.put('genome', g);
  }

  /** Today's effective limit: base daily budget plus any one-off overtime grant for today. */
  overtimeToday(g: Genome): number { const o = g.overtime; return o && o.day === this.today() ? o.units : 0; }
  limitToday(g: Genome): number { return g.compensation_guard.daily_budget_units + this.overtimeToday(g); }
  spentToday(g: Genome): number { return g.compensation_guard.spent_day === this.today() ? g.compensation_guard.spent_today_units : 0; }
  /** Returns false (and flips the bot off_duty) when the unit cost does not fit. */
  /** Reserve estimated units before a model call. Fails (nothing reserved) when it would exceed the bot daily limit or space pool. */
  reserveTurn(owner: string, g: Genome, space: Space): { ok: boolean; cost: number; downgraded: boolean; reason?: string; settle: (actual?: number) => void } {
    const full = g.loadout.model_tier === 'deep_reasoning' ? 20 : g.loadout.model_tier === 'balanced_work' ? 10 : 5;
    const day = this.today();
    if (g.compensation_guard.spent_day !== day) { g.compensation_guard.spent_day = day; g.compensation_guard.spent_today_units = 0; }
    const cap = this.limitToday(g);
    const bk = `${owner}|${g.ref}`; const sk = `${owner}|${space.ref}`;
    const botUsed = () => g.compensation_guard.spent_today_units + (this.reserved.get(bk) ?? 0);
    const poolLeft = () => space.token_budget_pool.total_units - space.token_budget_pool.spent_units - (this.reserved.get(sk) ?? 0);
    let cost = full; let downgraded = false;
    if (botUsed() + cost > cap && g.compensation_guard.over_budget_policy === 'downgrade_fast_model') { cost = 5; downgraded = true; }
    const noop = () => {};
    if (botUsed() + cost > cap) return { ok: false, cost, downgraded, reason: 'bot_budget_exhausted', settle: noop };
    if (cost > poolLeft()) return { ok: false, cost, downgraded, reason: 'space_pool_exhausted', settle: noop };
    this.reserved.set(bk, (this.reserved.get(bk) ?? 0) + cost);
    this.reserved.set(sk, (this.reserved.get(sk) ?? 0) + cost);
    let settled = false;
    const settle = (actual: number = cost) => {
      if (settled) return; settled = true;
      this.reserved.set(bk, Math.max(0, (this.reserved.get(bk) ?? 0) - cost));
      this.reserved.set(sk, Math.max(0, (this.reserved.get(sk) ?? 0) - cost));
      const fresh = this.repo.get<Genome>('genome', g.ref, owner) ?? g;
      if (fresh.compensation_guard.spent_day !== day) { fresh.compensation_guard.spent_day = day; fresh.compensation_guard.spent_today_units = 0; }
      fresh.compensation_guard.spent_today_units += actual;
      if (fresh !== g) g.compensation_guard = fresh.compensation_guard;
      space.token_budget_pool.spent_units += actual;
      this.repo.put('space', space);
      this.repo.put('genome', fresh);
    };
    return { ok: true, cost, downgraded, settle };
  }
  /** Back-compat: reserve and settle immediately at the estimate. */
  chargeTurn(owner: string, g: Genome, space: Space): { ok: boolean; cost: number; downgraded: boolean; reason?: string } {
    const r = this.reserveTurn(owner, g, space);
    if (r.ok) r.settle();
    return { ok: r.ok, cost: r.cost, downgraded: r.downgraded, ...(r.reason ? { reason: r.reason } : {}) };
  }

  /** Owner grants a bot a one-off extra allowance for today. Idempotent per key; total bounded to +100% of the base limit. */
  grantOvertime(owner: string, spaceRef: string, botRef: string, idem: string | undefined, input: Record<string, unknown>) {
    if (this.isLocked(owner)) throw locked423('Device is locked; unlock before granting overtime.');
    if (!idem) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Overtime grant requires an Idempotency-Key.', false, 'add_idempotency_key');
    if (idem.length > 120) throw invalid('Idempotency-Key is too long', { field: 'idempotency_key' });
    const space = this.space(owner, spaceRef);
    if (!space.bot_refs.includes(botRef)) throw notFound('bot', botRef);
    const g = this.genome(owner, botRef);
    const raw = input.extra_units;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) throw invalid('extra_units must be a positive integer', { field: 'extra_units' });
    const day = this.today();
    const digest = sha256({ spaceRef, botRef, raw });
    const cur = g.overtime && g.overtime.day === day ? g.overtime : { day, units: 0, grants: {} as Record<string, string> };
    const base = g.compensation_guard.daily_budget_units;
    const max = Math.max(base, 5);
    const view = (replayed: boolean, granted: number) => ({
      schema: 'assistant.overtime_grant.v1', space_ref: spaceRef, bot_ref: botRef, day, granted_units: granted, overtime_units: cur.units,
      base_limit_units: base, limit_units: base + cur.units, max_overtime_units: max, replayed,
    });
    const prior = cur.grants[idem];
    if (prior !== undefined) {
      if (!prior.startsWith(`${digest}:`)) throw conflict('idempotency_conflict', 'Same Idempotency-Key used with a different overtime payload.');
      return view(true, Number(prior.split(':')[1]));
    }
    if (cur.units + raw > max) throw conflict('overtime_cap_exceeded', 'Overtime is bounded to +100% of the daily limit.', { max_overtime_units: max, overtime_units: cur.units });
    cur.units += raw; cur.grants[idem] = `${digest}:${raw}`;
    g.overtime = cur; g.revision++;
    // A bot paused by an exhausted-budget request resumes; a deliberate off_duty bot stays off.
    for (const grp of this.groups(owner, spaceRef)) {
      const o = this.orch(owner, grp.ref);
      let hit = false;
      for (const r of o.overtime_requests) if (r.bot_ref === botRef && r.status === 'pending') { r.status = 'approved'; hit = true; }
      if (hit) { if (g.duty === 'off_duty') { g.duty = 'on'; g.appearance.state = 'idle'; } this.repo.put('orch', o); }
    }
    this.repo.put('genome', g);
    return view(false, raw);
  }

  budgetReport(owner: string, spaceRef: string) {
    const space = this.space(owner, spaceRef);
    const sk = `${owner}|${space.ref}`;
    return {
      schema: 'assistant.social_budget.v1', space_ref: space.ref, day: this.today(),
      pool: { total_units: space.token_budget_pool.total_units, spent_units: space.token_budget_pool.spent_units, reserved_units: this.reserved.get(sk) ?? 0 },
      bots: this.genomes(owner, space.ref).map((g) => ({ bot_ref: g.ref, limit_units: this.limitToday(g), base_limit_units: g.compensation_guard.daily_budget_units, overtime_units: this.overtimeToday(g), spent_units: this.spentToday(g), reserved_units: this.reserved.get(`${owner}|${g.ref}`) ?? 0 })),
    };
  }

  // ---------- memory isolation ----------
  addMemory(owner: string, spaceRef: string, input: Record<string, unknown>): MemoryItem {
    this.space(owner, spaceRef);
    const domain = oneOf(input.domain, ['personal', 'space_board', 'team_shared', 'bot_private'] as const, 'domain');
    const text = str(input.text, 'text', 1000);
    if (hasSecret(text)) throw invalid('Memory contains secret-like strings.', { reason: 'secret_detected' });
    const item: MemoryItem = { ref: rid('mem'), owner_ref: owner, space_ref: spaceRef, revision: 1, domain, family: typeof input.family === 'string' ? input.family.slice(0, 40) : 'general', ...(typeof input.bot_ref === 'string' ? { bot_ref: input.bot_ref } : {}), text };
    return this.repo.put('memory', item);
  }
  /**
   * Retrieval context for a bot (or the human owner) acting inside `spaceRef`.
   * Hard rules: never another space; 'personal' memory is owner-only (never bots);
   * 'bot_private' only for the owning bot.
   */
  retrieveMemory(owner: string, spaceRef: string, who: { kind: 'me' } | { kind: 'bot'; bot_ref: string }, query = ''): MemoryItem[] {
    this.space(owner, spaceRef);
    const q = query.trim().toLowerCase();
    return this.repo.list<MemoryItem>('memory', owner).filter((m) => {
      if (m.space_ref !== spaceRef) return false;
      if (m.domain === 'personal' && who.kind !== 'me') return false;
      if (m.domain === 'bot_private' && (who.kind !== 'bot' || m.bot_ref !== who.bot_ref)) return false;
      if ((m as { status?: string }).status === 'superseded') return false;
      return !q || m.text.toLowerCase().includes(q) || m.family.toLowerCase().includes(q);
    });
  }

  private temporalRecords(owner: string, spaceRef: string, topic?: string) {
    return this.repo
      .list<MemoryFact & { owner_ref: string; ref: string; revision: number; family?: string }>('memory', owner)
      .filter((m) => m.space_ref === spaceRef && typeof m.family === 'string' && (topic ? m.family === `temporal:${topic}` : m.family.startsWith('temporal:')));
  }

  private persistTemporalChain(owner: string, spaceRef: string, prior: Array<MemoryFact & { revision: number }>, next: MemoryFact[]) {
    for (const fact of next) {
      const prev = prior.find((p) => p.fact_ref === fact.fact_ref);
      this.repo.put('memory', {
        ...(prev ?? { ref: fact.fact_ref, owner_ref: owner, revision: 1 }),
        ref: fact.fact_ref,
        owner_ref: owner,
        space_ref: spaceRef,
        revision: (prev?.revision ?? 0) + 1,
        domain: 'space_board',
        family: `temporal:${fact.topic}`,
        topic: fact.topic,
        text: fact.text,
        status: fact.status,
        valid_from: fact.valid_from,
        ...(fact.valid_until ? { valid_until: fact.valid_until } : { valid_until: undefined }),
        ...(fact.superseded_by ? { superseded_by: fact.superseded_by } : { superseded_by: undefined }),
        fact_ref: fact.fact_ref,
      });
    }
  }

  admitTemporalFact(
    owner: string,
    spaceRef: string,
    topicRaw: string,
    textRaw: string,
    opts: { mode?: 'supersede' | 'contest' } = {},
  ): { fact: MemoryFact; active: MemoryFact[]; contested: MemoryFact[] } {
    if (this.isLocked(owner)) throw locked423('Device is locked; unlock before writing memory facts.');
    this.space(owner, spaceRef);
    const topic = str(topicRaw, 'topic', 64).trim();
    const text = str(textRaw, 'text', 500).trim();
    if (hasSecret(text)) throw invalid('Memory contains secret-like strings.', { reason: 'secret_detected' });
    const prior = this.temporalRecords(owner, spaceRef, topic);
    const incoming: MemoryFact = {
      fact_ref: rid('fact'),
      space_ref: spaceRef,
      topic,
      text,
      status: 'active',
      valid_from: this.iso(),
    };
    const next = admitFact(prior, incoming, opts);
    this.persistTemporalChain(owner, spaceRef, prior, next);
    const stored = next.find((f) => f.fact_ref === incoming.fact_ref)!;
    return {
      fact: stored,
      active: factsForPrompt(next, spaceRef),
      contested: next.filter((f) => f.status === 'contested'),
    };
  }

  listTemporalFacts(owner: string, spaceRef: string, filter: { status?: MemoryFactStatus; topic?: string } = {}) {
    this.space(owner, spaceRef);
    const locked = this.isLocked(owner);
    const all = this.temporalRecords(owner, spaceRef, filter.topic)
      .filter((f) => !filter.status || f.status === filter.status)
      .map((f) => ({
        fact_ref: f.fact_ref,
        space_ref: spaceRef,
        topic: f.topic,
        status: f.status,
        valid_from: f.valid_from,
        ...(f.valid_until ? { valid_until: f.valid_until } : {}),
        ...(f.superseded_by ? { superseded_by: f.superseded_by } : {}),
        ...(locked ? { text: '', redacted_preview: REDACTED } : { text: f.text }),
      }));
    return { schema: 'assistant.memory_graph.v2', space_ref: spaceRef, facts: all, locked };
  }

  resolveTemporalFact(owner: string, spaceRef: string, factRef: string, decisionRaw: unknown) {
    if (this.isLocked(owner)) throw locked423('Device is locked; unlock before resolving contested facts.');
    this.space(owner, spaceRef);
    const decision = oneOf(decisionRaw, ['keep', 'discard'] as const, 'decision');
    const prior = this.temporalRecords(owner, spaceRef);
    const target = prior.find((f) => f.fact_ref === factRef);
    if (!target) throw notFound('temporal fact', factRef);
    const next = resolveContestedFact(prior, factRef, decision, this.iso());
    this.persistTemporalChain(owner, spaceRef, prior, next);
    const resolved = next.find((f) => f.fact_ref === factRef)!;
    return {
      schema: 'assistant.memory_graph.v2',
      space_ref: spaceRef,
      resolved,
      active: factsForPrompt(next, spaceRef),
      contested: next.filter((f) => f.status === 'contested'),
    };
  }

  colleagueChemistry(owner: string, spaceRef: string) {
    this.space(owner, spaceRef);
    const gs = new Map(this.genomes(owner, spaceRef).map((g) => [g.ref, g]));
    const pairTurns = new Map<string, { a: string; b: string; turns: number }>();
    for (const grp of this.groups(owner, spaceRef)) {
      const botMsgs = grp.messages.filter((m) => m.author_kind === 'bot');
      for (let i = 1; i < botMsgs.length; i++) {
        const x = botMsgs[i - 1]!.author_ref;
        const y = botMsgs[i]!.author_ref;
        if (x === y || !gs.has(x) || !gs.has(y)) continue;
        const [a, b] = x < y ? [x, y] : [y, x];
        const key = `${a}::${b}`;
        const cur = pairTurns.get(key) ?? { a: a!, b: b!, turns: 0 };
        cur.turns += 1;
        pairTurns.set(key, cur);
      }
    }
    return [...pairTurns.values()].slice(0, 8).map(({ a, b, turns }) => {
      const ga = gs.get(a)!;
      const gb = gs.get(b)!;
      const rateAvg = ((ga.career.first_pass_accept_rate ?? 0.8) + (gb.career.first_pass_accept_rate ?? 0.8)) / 2;
      const synergy = Math.min(1, Math.round((0.5 + Math.min(0.3, turns * 0.05) + rateAvg * 0.2) * 100) / 100);
      return {
        pair: [a, b] as [string, string],
        shared_turns: turns,
        synergy_score: synergy,
        handoff_style: `${ga.charter.role_title} -> ${gb.charter.role_title}: structured bullet summary`,
      };
    });
  }

  contextPack(owner: string, spaceRef: string, activeTasteRules: string[] = [], maxBytes = 2048): ContextPack {
    if (this.isLocked(owner)) throw locked423('Device is locked; unlock before exporting a context pack.');
    this.space(owner, spaceRef);
    const facts = this.temporalRecords(owner, spaceRef);
    const chem = this.colleagueChemistry(owner, spaceRef).map((c) => `${c.handoff_style} (synergy=${c.synergy_score})`);
    return buildContextPack({
      space_ref: spaceRef,
      facts,
      taste_rules: activeTasteRules,
      chemistry_notes: chem,
      max_bytes: maxBytes,
    });
  }

  // ---------- stage ----------
  orch(owner: string, groupRef: string) {
    const o = this.repo.get<Orch>('orch', `orch_${groupRef}`, owner);
    if (!o) throw notFound('orchestration', groupRef);
    return o;
  }
  newOrch(owner: string, groupRef: string): Orch {
    return { ref: `orch_${groupRef}`, owner_ref: owner, revision: 1, group_ref: groupRef, status: 'idle', max_auto_turns: 4, consecutive_bot_turns: 0, remaining_plan: [], overtime_requests: [], rulings: [], rr_cursor: 0 };
  }

  stage(owner: string, spaceRef: string, opts: { reducedMotion?: boolean } = {}) {
    const locked = this.isLocked(owner);
    const gs = this.genomes(owner, spaceRef);
    const groups = this.groups(owner, spaceRef);
    const round = new Set(groups.flatMap((g) => g.roundtable));
    const pending = new Map<string, string>();
    for (const g of groups) {
      const o = this.orch(owner, g.ref);
      if (o.status === 'suspended_for_ruling' && o.pending_ruling) pending.set(g.lead_bot_ref, g.ref);
    }
    const sparkToday = this.repo.list<SocialRecord & { bot_refs?: string[]; day?: string }>('spark', owner, (s) => s.space_ref === spaceRef && s.day === this.today()).at(-1);
    const seats = gs.map((g) => {
      let activity: Activity = g.duty === 'off_duty' ? 'off_duty' : g.activity;
      if (g.activity === 'unknown') activity = 'unknown';
      else if (g.duty !== 'off_duty' && pending.has(g.ref)) activity = 'needs_you';
      else if (g.duty !== 'off_duty' && round.has(g.ref)) activity = 'discussing';
      const zone = activity === 'working' ? 'work_desks' : activity === 'discussing' ? 'roundtable' : activity === 'needs_you' ? 'needs_you_counter'
        : activity === 'archive' ? 'archive_shelf' : activity === 'blocked' || activity === 'unknown' ? 'reconcile_bay' : 'cozy_lounge';
      const actions: Array<Record<string, unknown>> = [];
      if (activity === 'unknown') actions.push({ action: 'reconcile', label: '对账', route: `POST /v1/social/bots/${g.ref}/reconcile` });
      else if (activity === 'needs_you') actions.push({ action: 'approve_ruling', group_ref: pending.get(g.ref), route: `POST /v1/social/groups/${pending.get(g.ref)}/rulings` });
      else if (activity === 'blocked') actions.push({ action: 'reconcile', label: '对账' });
      const bubble = activity === 'working'
        ? (locked ? { redacted_preview: '工作中 · 已保护' } : { text: `${g.charter.role_title} 工作中` })
        : activity === 'discussing' ? (locked ? { redacted_preview: REDACTED } : { text: '圆桌讨论中' }) : undefined;
      return {
        bot_ref: g.ref, name: locked ? undefined : g.name, station_prop: g.appearance.station_prop,
        appearance_state: activity === 'discussing' ? 'discussing' : activity === 'off_duty' ? 'off_duty' : g.appearance.state,
        activity, zone, ...(bubble ? { bubble } : {}), actions,
        movement: opts.reducedMotion ? 'none' : zone === 'roundtable' ? 'walk_to_roundtable' : 'none',
        ...(sparkToday?.bot_refs?.includes(g.ref) && activity === 'idle' ? { lounge: { coffee_machine: true, bulb: true } } : {}),
      };
    });
    return {
      schema: 'assistant.live_stage.v1', space_ref: spaceRef, mode: 'split', zones: [...ZONES], motion: opts.reducedMotion ? 'reduced' : 'full',
      actors: stageActors(seats as Array<Record<string, unknown>>), seats, needs_you_count: seats.filter((s) => s.activity === 'needs_you').length, locked,
    };
  }

  // ---------- client wire view of a space ----------
  spaceView(owner: string, space: Space, locked = this.isLocked(owner)) {
    const gs = this.genomes(owner, space.ref);
    const board = this.repo.list<MemoryItem>('memory', owner, (m) => m.space_ref === space.ref && m.domain === 'space_board');
    const byDept = new Map<string, { spend: number; accepted: number }>();
    for (const g of gs) {
      const k = g.charter.department ?? g.charter.role_title;
      const e = byDept.get(k) ?? { spend: 0, accepted: 0 };
      e.spend += this.spentToday(g); e.accepted += g.career.accepted_first_pass ?? 0;
      byDept.set(k, e);
    }
    const company = space.archetype === 'company';
    return {
      ...space, serendipity_enabled: space.serendipity_enabled !== false, name: locked ? REDACTED : space.name, panel_names: space.panels,
      roster: gs.map((g) => ({ bot_ref: g.ref, role_title: g.charter.role_title })),
      budget_pool: space.token_budget_pool, memory_privacy: { default_tier: 'personal' },
      panels: {
        okr: [], 
        pnl: company ? [...byDept].map(([department, e]) => ({ department, spend_units: e.spend, accepted_deliverables: e.accepted })) : [],
        sop: company ? gs.map((g) => ({ step_id: g.ref, title: g.charter.role_title, owner_ref: g.ref })) : [],
        fridge_notes: board.filter((m) => m.family === 'fridge_notes').map((m) => ({ note_id: m.ref, text: locked ? '' : m.text })).filter((n) => n.text),
        care_calendar: board.filter((m) => m.family === 'care_calendar').map((m) => ({ event_id: m.ref, title: locked ? '' : m.text, kind: 'other' })).filter((n) => n.title),
        bounty_board: locked ? [] : (space.bounties ?? []),
      },
    };
  }

  // ---------- town bounty board ----------
  private bounty(space: Space, id: string): Bounty {
    const b = (space.bounties ?? []).find((x) => x.bounty_id === id);
    if (!b) throw notFound('bounty', id);
    return b;
  }
  postBounty(owner: string, spaceRef: string, input: Record<string, unknown>) {
    const space = this.space(owner, spaceRef);
    if (space.archetype !== 'town') throw invalid('Bounties exist only in town spaces.', { field: 'archetype' });
    const title = str(input.title, 'title', 80);
    if (hasSecret(title)) throw invalid('Bounty contains secret-like strings.', { reason: 'secret_detected' });
    (space.bounties ??= []).push({ bounty_id: rid('bty'), title, status: 'open', bids: [] });
    space.revision++;
    this.repo.put('space', space);
    return { space: this.spaceView(owner, space) };
  }
  submitBid(owner: string, spaceRef: string, bountyId: string, input: Record<string, unknown>) {
    const space = this.space(owner, spaceRef);
    const b = this.bounty(space, bountyId);
    if (b.status !== 'open') throw conflict('bounty_closed', 'This bounty is no longer open.');
    const pitch = str(input.pitch, 'pitch', 100);
    if (hasSecret(input)) throw invalid('Bid contains secret-like strings.', { reason: 'secret_detected' });
    const workshop = str(input.workshop_ref, 'workshop_ref', 80);
    const est = input.estimated_units;
    if (est !== null && est !== undefined && !(typeof est === 'number' && Number.isFinite(est) && est >= 0 && est <= 1_000_000)) throw invalid('estimated_units must be a non-negative number or null', { field: 'estimated_units' });
    if (b.bids.length >= 20) throw conflict('bid_limit', 'This bounty already has 20 bids.');
    b.bids.push({ bid_id: rid('bid'), workshop_ref: workshop, pitch, estimated_units: typeof est === 'number' ? est : null });
    space.revision++;
    this.repo.put('space', space);
    return { space: this.spaceView(owner, space) };
  }
  pickBid(owner: string, spaceRef: string, bountyId: string, input: Record<string, unknown>) {
    const space = this.space(owner, spaceRef);
    const b = this.bounty(space, bountyId);
    if (b.status !== 'open') throw conflict('bounty_closed', 'This bounty is no longer open.');
    const bidId = str(input.bid_id, 'bid_id', 80);
    const bid = b.bids.find((x) => x.bid_id === bidId);
    if (!bid) throw notFound('bid', bidId);
    const gs = this.genomes(owner, spaceRef);
    const winner = gs.find((g) => g.ref === bid.workshop_ref || g.blueprint_ref === bid.workshop_ref);
    const lead = gs.find((g) => g.soul.archetype === 'strategist') ?? gs[0];
    const members = [...new Set([winner, lead].filter((g): g is Genome => !!g).map((g) => g.ref))];
    if (!members.length) throw conflict('empty_space', 'The space has no members to form a crew.');
    const grp: Group = { ref: rid('grp'), owner_ref: owner, space_ref: spaceRef, revision: 1, name: `剧组 · ${b.title}`.slice(0, 40), member_bot_refs: members, lead_bot_ref: (winner ?? lead)!.ref, mode: 'lead_moderated', messages: [], roundtable: [], completed_turns: 0 };
    this.repo.put('group', grp);
    this.repo.put('orch', this.newOrch(owner, grp.ref));
    space.group_refs.push(grp.ref);
    b.status = 'picked'; b.winner_bid_id = bid.bid_id; b.crew_group_ref = grp.ref;
    space.revision++;
    this.repo.put('space', space);
    return { space: this.spaceView(owner, space), group_ref: grp.ref };
  }

  // ---------- serendipity ----------
  serendipityTick(owner: string, spaceRef: string) {
    const space = this.space(owner, spaceRef);
    const day = this.today();
    const budget = space.daily_serendipity_budget_units;
    const used = this.repo.list<SocialRecord & { day?: string }>('spark', owner, (s) => s.space_ref === spaceRef && s.day === day).length;
    const base = { schema: 'assistant.serendipity_tick.v1', space_ref: spaceRef, sparks: [] as unknown[], count: 0 };
    if (space.serendipity_enabled === false) return { ...base, skipped: true, spent: false, reason: 'serendipity_paused' };
    if (budget <= 0) return { ...base, reason: 'serendipity_disabled' };
    if (used >= budget) return { ...base, reason: 'daily_budget_spent' };
    const gs = this.genomes(owner, spaceRef);
    const groups = this.groups(owner, spaceRef);
    const busy = gs.some((g) => g.activity !== 'idle') || groups.some((g) => g.roundtable.length > 0 || this.orch(owner, g.ref).status !== 'idle');
    if (busy) return { ...base, reason: 'space_not_idle' };
    const idle = gs.filter((g) => g.duty === 'on');
    let pair: [Genome, Genome] | undefined;
    for (const a of idle) { const b = idle.find((x) => x.ref !== a.ref && x.soul.archetype !== a.soul.archetype); if (b) { pair = [a, b]; break; } }
    if (!pair) return { ...base, reason: 'no_complementary_pair' };
    const spark = {
      ref: rid('spark'), owner_ref: owner, space_ref: spaceRef, revision: 1, day, bot_refs: [pair[0].ref, pair[1].ref],
      card: { type: 'watercooler_spark', title: `${pair[0].name} × ${pair[1].name}`, text: `${pair[0].charter.role_title}（${pair[0].soul.archetype}）与 ${pair[1].charter.role_title}（${pair[1].soul.archetype}）的互补点子：把各自本周最卡的一件事互换视角看一遍。`, placement: space.archetype === 'town' ? 'town_daily' : 'morning_brief', popup: false },
    };
    this.repo.put('spark', spark);
    return { ...base, sparks: [spark.card], count: 1, spark: { spark_id: spark.ref, bot_refs: spark.bot_refs, text: spark.card.text } };
  }

  // ---------- market ----------
  private imports(owner: string, kind: 'import_blueprint' | 'import_org_pack') {
    return this.repo.list<SocialRecord & { kind?: string; manifest?: any }>('install', owner, (r) => r.kind === kind);
  }
  resolveImported(owner: string) {
    return (ref: string): BlueprintManifest | undefined => this.imports(owner, 'import_blueprint').find((i) => i.manifest?.blueprint_id === ref)?.manifest;
  }
  listBlueprints(owner: string) {
    return { schema: 'assistant.market_blueprints.v1', blueprints: [...BLUEPRINTS, ...this.imports(owner, 'import_blueprint').map((i) => ({ ...i.manifest!, imported: true }))] };
  }
  listOrgPacks(owner?: string) {
    return { schema: 'assistant.market_org_packs.v1', org_packs: [...ORG_PACKS, ...(owner ? this.imports(owner, 'import_org_pack').map((i) => ({ ...i.manifest!, imported: true })) : [])] };
  }

  importManifest(owner: string, rawInput: Record<string, unknown>) {
    // The client posts the manifest itself; the control-plane envelope is { manifest }.
    const input: Record<string, unknown> = isObj(rawInput.manifest) ? rawInput : { manifest: rawInput };
    if (!isObj(input.manifest)) throw invalid('manifest is required', { field: 'manifest' });
    if (hasSecret(input)) throw invalid('Import contains secret-like strings.', { reason: 'secret_detected' });
    const kind = oneOf(input.manifest.kind, ['bot_blueprint', 'org_pack'] as const, 'manifest.kind');
    const resolver = (ref: string) => blueprintByRef(ref) ?? this.resolveImported(owner)(ref);
    if (kind === 'bot_blueprint') {
      const manifest = validateBlueprint(input.manifest);
      const rec = this.repo.put('install', { ref: rid('imp'), owner_ref: owner, revision: 1, kind: 'import_blueprint', manifest, at: this.iso() });
      return { schema: 'assistant.market_import.v1', kind, ref: manifest.blueprint_id, manifest_digest: manifest.manifest_digest, import_ref: rec.ref, executable_code: false, blueprint: manifest };
    }
    const manifest = validateOrgPack(input.manifest, resolver);
    const rec = this.repo.put('install', { ref: rid('imp'), owner_ref: owner, revision: 1, kind: 'import_org_pack', manifest, at: this.iso() });
    return { schema: 'assistant.market_import.v1', kind, ref: manifest.pack_id, manifest_digest: manifest.manifest_digest, import_ref: rec.ref, executable_code: false, org_pack: manifest };
  }

  tryout(owner: string, input: Record<string, unknown>) {
    let bp: BlueprintManifest | undefined;
    const bref = typeof input.blueprint_ref === 'string' ? input.blueprint_ref : typeof input.blueprint_id === 'string' ? input.blueprint_id : undefined;
    if (bref) bp = blueprintByRef(bref) ?? this.resolveImported(owner)(bref);
    else if (isObj(input.manifest)) bp = validateBlueprint(input.manifest);
    if (!bp) throw invalid('blueprint_ref or manifest required', { field: 'blueprint_ref' });
    const prompt = typeof input.prompt === 'string' ? input.prompt : '';
    if (hasSecret(prompt)) throw invalid('Prompt contains secret-like strings.', { reason: 'secret_detected' });
    const t = tryout(bp, FLAVOR.get(bp.blueprint_id)?.motto ?? '', prompt);
    return {
      ...t, blueprint: bp, style: t.style_preview, animation_slots: [t.skeleton_animation.clip, t.skeleton_animation.state],
      readiness: [...bp.connector_refs.map((ref) => ({ ref, kind: 'connector', ready: false })), ...bp.mcp_tool_scopes.map((ref) => ({ ref, kind: 'mcp', ready: false })), ...bp.skill_refs.map((ref) => ({ ref, kind: 'skill', ready: false }))],
      writes: 0,
    };
  }

  install(owner: string, idem: string | undefined, rawInput: Record<string, unknown>) {
    if (!idem) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Install requires an Idempotency-Key.', false, 'add_idempotency_key');
    // Client wire names (pack_id / blueprint_id) are aliases of the control-plane names.
    const input: Record<string, unknown> = { ...rawInput };
    if (input.pack_ref === undefined && input.pack_id !== undefined) input.pack_ref = input.pack_id;
    if (input.blueprint_ref === undefined && input.blueprint_id !== undefined) input.blueprint_ref = input.blueprint_id;
    const withView = (r: Record<string, unknown>, replayed: boolean) => {
      const sp = this.repo.get<Space>('space', String(r.space_ref), owner);
      return { ...r, replayed, ...(sp ? { space: this.spaceView(owner, sp) } : {}), installed_bot_refs: r.bot_refs ?? [] };
    };
    const digest = sha256(rawInput);
    const prior = this.repo.list<SocialRecord & { kind?: string; idem?: string; payload_digest?: string; result?: unknown }>('install', owner, (r) => r.kind === 'install' && r.idem === idem)[0];
    if (prior) {
      if (prior.payload_digest !== digest) throw conflict('idempotency_conflict', 'Same Idempotency-Key used with a different install payload.');
      return withView(prior.result as Record<string, unknown>, true);
    }
    const resolve = (ref: string) => blueprintByRef(ref) ?? this.resolveImported(owner)(ref);
    let result: Record<string, unknown>;
    // Offer budget: integer 1..1000; absent → the blueprint's tier default (20/40/60).
    let budget: number | undefined;
    if (input.daily_budget_units !== undefined) {
      const b = input.daily_budget_units;
      if (typeof b !== 'number' || !Number.isInteger(b) || b < 1 || b > 1000) throw invalid('daily_budget_units must be an integer in 1..1000', { field: 'daily_budget_units' });
      budget = b;
    }
    let targetGroup: Group | undefined;
    if (input.target_group_ref !== undefined) {
      const ref = str(input.target_group_ref, 'target_group_ref', 80);
      targetGroup = this.repo.get<Group>('group', ref, owner);
      if (!targetGroup) throw notFound('group', ref);
      if (typeof input.space_ref === 'string' && targetGroup.space_ref !== input.space_ref) throw invalid('target_group_ref must belong to space_ref', { field: 'target_group_ref' });
      if (input.space_ref === undefined) input.space_ref = targetGroup.space_ref;
    }
    const addBot = (space: Space, bp: BlueprintManifest) => {
      const g = genomeFromBlueprint(bp, owner, space.ref, `bot_${space.ref.slice(6)}_${slug(bp.blueprint_id.replace(/^bp_/, ''))}_${space.bot_refs.length + 1}`, budget);
      this.repo.put('genome', g);
      space.bot_refs.push(g.ref);
      const into = targetGroup ? [targetGroup] : this.groups(owner, space.ref).slice(0, 1);
      for (const gr of into) { gr.member_bot_refs.push(g.ref); gr.revision++; this.repo.put('group', gr); }
      return g;
    };
    if (typeof input.pack_ref === 'string') {
      const pack = (this.listOrgPacks(owner).org_packs as OrgPackManifest[]).find((p) => p.pack_id === input.pack_ref);
      if (!pack) throw notFound('org pack', input.pack_ref);
      if (typeof input.space_ref === 'string') {
        // Install the pack's roster into an existing space (client "send offer" flow).
        const space = this.space(owner, input.space_ref);
        const bps = pack.blueprint_refs.map((r) => resolve(r)).filter((x): x is BlueprintManifest => !!x);
        if (!bps.length) throw invalid('Org pack has no resolvable blueprints', { field: 'pack_id' });
        const added = bps.map((bp) => addBot(space, bp).ref);
        space.revision++; this.repo.put('space', space);
        result = { schema: 'assistant.market_install.v1', kind: 'org_pack', pack_ref: pack.pack_id, space_ref: space.ref, bot_refs: added, ...(targetGroup ? { target_group_ref: targetGroup.ref } : {}), capability_readiness: this.readiness(connectorsOf(pack.blueprint_refs, resolve)) };
      } else {
        const space = this.createSpace(owner, { archetype: pack.archetype, name: typeof input.name === 'string' ? input.name : pack.name }, { roster: pack.blueprint_refs, groups: pack.group_names.map((n) => ({ name: n, members: 'all' as const })), pack_ref: pack.pack_id, resolve, daily_budget_units: budget });
        result = { schema: 'assistant.market_install.v1', kind: 'org_pack', pack_ref: pack.pack_id, space_ref: space.ref, bot_refs: space.bot_refs, group_refs: space.group_refs, capability_readiness: this.readiness(connectorsOf(pack.blueprint_refs, resolve)) };
      }
    } else if (typeof input.blueprint_ref === 'string') {
      const bp = resolve(input.blueprint_ref);
      if (!bp) throw notFound('blueprint', input.blueprint_ref);
      const space = this.space(owner, str(input.space_ref, 'space_ref', 80));
      const g = addBot(space, bp);
      space.revision++; this.repo.put('space', space);
      result = { schema: 'assistant.market_install.v1', kind: 'blueprint', blueprint_ref: bp.blueprint_id, space_ref: space.ref, bot_refs: [g.ref], ...(targetGroup ? { target_group_ref: targetGroup.ref } : {}), capability_readiness: this.readiness(bp.connector_refs) };
    } else throw invalid('pack_ref or blueprint_ref required', { field: 'pack_ref' });
    this.repo.put('install', { ref: rid('inst'), owner_ref: owner, revision: 1, kind: 'install', idem, payload_digest: digest, result, at: this.iso() });
    return withView(result, false);
  }
  private readiness(connectors: string[]) {
    return connectors.map((c) => ({ ref: c, kind: 'connector', ready: false, note: '本机未验证该连接器；未配置前相关工具保持只读不可用。' }));
  }
}

export interface Orch extends SocialRecord {
  group_ref: string; status: 'idle' | 'running' | 'suspended_for_ruling'; max_auto_turns: number; consecutive_bot_turns: number;
  remaining_plan: Array<{ bot_ref: string; role: string; topic: string; extra?: Record<string, unknown> }>;
  pending_ruling?: { ruling_ref: string; reason: string; block: Record<string, unknown> };
  overtime_requests: Array<{ request_ref: string; bot_ref: string; reason: string; requested_extra_units: number; status: 'pending' | 'approved' | 'denied' }>;
  rulings: Array<{ ruling_ref: string; option_id: string; at: string }>;
  rr_cursor: number;
}
export { etagOf };
