import { socialHub } from '../teams/collaboration.js';
import { ControlPlaneApiError } from '../errors.js';
import type { BotJob, BotProfile, ControlPlane } from '../core.js';
import { validateAppearance as validateBotAppearance, type BotAppearance } from '../appearance.js';
import type { Genome } from './genome.js';
import type { AssistantDb } from '../db/client.js';
import { applyRuling, orchView, postGroupMessage } from './orchestrator.js';
import { SocialService, etagOf, type Group, type SocialChange, type SocialTopic } from './service.js';
import { runV3IntelligenceEval } from './eval-suite.js';
import { bridgeTasteRuleToPinax, emitSocialSseEvent, evaluateDeliverableChecks, executeGroundedSocialTurn } from './runtime-bridge.js';
import { invalid, isObj, notFound, oneOf } from './util.js';

export const SOCIAL_CAPABILITY = 'social_workos_v2';

export { SocialHub } from './hub.js';
export { collaborationFor, socialHub, socialTeamProjections } from '../teams/collaboration.js';

const SOUL_TO_JOB: Record<string, BotJob> = { steward: 'chief_of_staff', strategist: 'research', challenger: 'research', guardian: 'archivist', executor: 'inbox', creator: 'custom' };
function hueOf(ref: string): number {
  let h = 0;
  for (const ch of ref) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}
/** Genome → BotProfile (deterministic). Only a v1 BotAppearance is carried over; the genome's station/state hints stay social-only. */
export function botProfileFromGenome(g: Genome, spaceName?: string): BotProfile {
  let appearance: BotAppearance | undefined;
  if ((g.appearance as { v?: unknown }).v === 1) {
    try { appearance = validateBotAppearance(g.appearance); } catch { appearance = undefined; }
  }
  return {
    bot_ref: g.ref, owner_ref: g.owner_ref, display_name: g.name,
    role_summary: (g.charter.deliverable_contract || g.charter.role_title).slice(0, 300),
    authority: 'product_run_facade', canonical_chat_ref: `chat_${g.ref}`,
    live_owner_state: 'idle', delivery_state: 'completed',
    status_note: spaceName ? `来自模板 · ${spaceName}` : '来自模板',
    updated_at: String(g.updated_at ?? g.created_at ?? new Date().toISOString()),
    job: SOUL_TO_JOB[g.soul.archetype] ?? 'custom',
    avatar_hue: appearance?.palette.hue ?? hueOf(g.ref),
    ...(appearance ? { appearance } : {}),
    revision: 1, editable: true, runtime_ref: g.loadout.runtime_ref,
  };
}
/** Installed genomes not yet in the bot store, surfaced as regular Bots so they can be chatted with. */
export function socialBotProjections(control: ControlPlane, owner: string): BotProfile[] {
  const svc = socialHub(control).svc;
  return svc.listSpaces(owner).flatMap((sp) => svc.genomes(owner, sp.ref).filter((g) => !control.store.bots.has(g.ref)).map((g) => botProfileFromGenome(g, sp.name)));
}
/** Materialize one installed genome into the bot store (first message / edit). Returns undefined when no genome exists. */
export function materializeSocialBot(control: ControlPlane, owner: string, botRef: string): BotProfile | undefined {
  const svc = socialHub(control).svc;
  const g = svc.repo.get<Genome>('genome', botRef, owner);
  if (!g) return undefined;
  const sp = svc.repo.get('space', g.space_ref, owner) as { name?: string } | undefined;
  const bot = botProfileFromGenome(g, sp?.name);
  control.store.bots.set(bot.bot_ref, bot);
  return bot;
}
/** Keep the genome's name/appearance in step with Bot edits made in the Bots page. */
export function syncGenomeFromBot(control: ControlPlane, bot: BotProfile): void {
  const svc = socialHub(control).svc;
  const g = svc.repo.get<Genome>('genome', bot.bot_ref, bot.owner_ref);
  if (!g) return;
  let changed = false;
  if (g.name !== bot.display_name) { g.name = bot.display_name; changed = true; }
  if (bot.appearance && JSON.stringify(bot.appearance) !== JSON.stringify(g.appearance)) {
    g.appearance = { ...bot.appearance, station_prop: g.appearance.station_prop, state: g.appearance.state } as unknown as Genome['appearance'];
    changed = true;
  }
  if (changed) { g.revision++; g.updated_at = new Date().toISOString(); svc.repo.put('genome', g); }
}

/** Optional durability: write-through to Drizzle tables on PGlite/PostgreSQL. */
export async function attachSocialDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await socialHub(control).svc.repo.attach(db);
}

/** Refs-only change classification from the mutation path; never reads message text. */
function classifyChange(svc: SocialService, owner: string, p: string, data: unknown): SocialChange {
  const seg = p.split('/').filter(Boolean).slice(1).map(dec);
  const out = (topic: SocialTopic, extra: Partial<SocialChange> = {}): SocialChange => ({ topic, ...extra });
  const dref = isObj(data) && typeof data.space_ref === 'string' ? data.space_ref : undefined;
  if (seg[0] === 'market') return out('market', { ...(dref ? { space_ref: dref } : {}) });
  if (seg[0] === 'canvas') return out('canvas', seg[1] ? { ref: seg[1] } : {});
  if (seg[0] === 'missions' || seg[0] === 'leases') return out('mission', seg[1] ? { ref: seg[1] } : {});
  if (seg[0] === 'social' && seg[1] === 'groups' && seg[2]) {
    const g = svc.repo.get<Group>('group', seg[2], owner);
    return out('group', { group_ref: seg[2], ...(g ? { space_ref: g.space_ref } : {}) });
  }
  if (seg[0] === 'social' && seg[1] === 'spaces') {
    const sp = seg[2] && seg[2] !== 'import' ? { space_ref: seg[2] } : {};
    const sub = seg[3];
    if (sub === 'stage' || sub === 'serendipity') return out('stage', sp);
    if (sub === 'bots') return out('genome', sp);
    if (sub === 'genomes' || sub === 'roster') return out('genome', sp);
    if (sub === 'verifier' || sub === 'missions') return out('mission', sp);
    return out('space', sp);
  }
  if (seg[0] === 'social' && (seg[1] === 'genomes' || seg[1] === 'bots')) return out('genome', seg[2] ? { ref: seg[2] } : {});
  if (seg[0] === 'social' && (seg[1] === 'verifier' || seg[1] === 'verifications')) return out('mission');
  return out('space');
}

const CORS = { 'access-control-allow-origin': '*' };
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { ...CORS, ...headers } });
const dec = (s: string) => decodeURIComponent(s);

/** Returns undefined when the path is not a social/work-os v2 route. */
export async function dispatchSocialRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  if (!/^\/v1\/(social|market|canvas|missions|leases|rhythm|taste|playbooks)(\/|$)/.test(p)) return undefined;
  const method = request.method.toUpperCase();
  const hub = socialHub(control);
  const { svc } = hub;
  const ifMatch = request.headers.get('if-match') ?? undefined;
  const idem = request.headers.get('idempotency-key') ?? undefined;
  const body = async (): Promise<Record<string, unknown>> => {
    const v = await request.json().catch(() => ({}));
    return isObj(v) ? v : {};
  };
  if (method !== 'GET' && control.store.killSwitches.writer) throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  const done = async <T>(data: T, status = 200, headers: Record<string, string> = {}) => {
    await svc.repo.settle();
    if (method !== 'GET') { try { svc.onChanged(owner, classifyChange(svc, owner, p, data)); } catch { /* notification is best-effort */ } }
    return json(data, status, headers);
  };
  let m: RegExpMatchArray | null;

  if (p === '/v1/social/spaces') {
    if (method === 'GET') return json({ schema: 'assistant.social_spaces.v1', spaces: svc.listSpaces(owner).map((x) => svc.spaceView(owner, x)), locked: svc.isLocked(owner) });
    if (method === 'POST') {
      const space = svc.createSpace(owner, await body());
      return done({ schema: 'assistant.social_org.v1', space: svc.spaceView(owner, space), snapshot_route: `/v1/social/spaces/${space.ref}` }, 201);
    }
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)$/)) && method === 'GET') {
    return json(svc.snapshot(owner, dec(m[1]!), { reducedMotion: url.searchParams.get('reduced_motion') === '1' }));
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)$/)) && method === 'PATCH') {
    const sp = svc.patchSpace(owner, dec(m[1]!), await body(), ifMatch);
    return done({ schema: 'assistant.social_org.v1', space: svc.spaceView(owner, sp) }, 200, { etag: etagOf(sp.revision) });
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/bots\/([^/]+)\/overtime-grant$/)) && method === 'POST') {
    const out = svc.grantOvertime(owner, dec(m[1]!), dec(m[2]!), idem, await body());
    return done(out, out.replayed ? 200 : 201);
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/budget$/)) && method === 'GET') return json(svc.budgetReport(owner, dec(m[1]!)));
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/stage$/)) && method === 'GET') {
    svc.space(owner, dec(m[1]!));
    return json(svc.stage(owner, dec(m[1]!), { reducedMotion: url.searchParams.get('reduced_motion') === '1' }));
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/serendipity\/tick$/)) && method === 'POST') return done(svc.serendipityTick(owner, dec(m[1]!)));
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/memory$/))) {
    const space = dec(m[1]!);
    if (method === 'GET') {
      const bot = url.searchParams.get('bot_ref');
      const items = svc.retrieveMemory(owner, space, bot ? { kind: 'bot', bot_ref: bot } : { kind: 'me' }, url.searchParams.get('q') ?? '');
      const locked = svc.isLocked(owner);
      return json({ schema: 'assistant.social_memory.v1', space_ref: space, items: items.map((i) => (locked ? { ...i, text: '', redacted_preview: '已保护（锁屏）' } : i)) });
    }
    if (method === 'POST') return done(svc.addMemory(owner, space, await body()), 201);
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/memory\/facts$/))) {
    const space = dec(m[1]!);
    if (method === 'GET') {
      const stRaw = url.searchParams.get('status') ?? undefined;
      const status = stRaw ? oneOf(stRaw, ['active', 'superseded', 'contested'] as const, 'status') : undefined;
      return json(svc.listTemporalFacts(owner, space, { status, topic: url.searchParams.get('topic') ?? undefined }));
    }
    if (method === 'POST') {
      const b = await body();
      const mode = b.mode === 'contest' ? 'contest' : 'supersede';
      const admitted = svc.admitTemporalFact(owner, space, String(b.topic ?? ''), String(b.text ?? ''), { mode });
      return done({ schema: 'assistant.memory_graph.v2', space_ref: space, ...admitted }, 201);
    }
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/memory\/facts\/([^/]+)\/resolve$/)) && method === 'POST') {
    const b = await body();
    return done(svc.resolveTemporalFact(owner, dec(m[1]!), dec(m[2]!), b.decision));
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/context-pack$/)) && method === 'GET') {
    const space = dec(m[1]!);
    const activeTastes = (hub.taste.list(owner, 'active').rules as Array<{ text?: string }>).map((r) => r.text ?? '').filter(Boolean);
    const maxBytes = url.searchParams.get('max_bytes') ? Number(url.searchParams.get('max_bytes')) : 2048;
    return json(svc.contextPack(owner, space, activeTastes, maxBytes));
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/grounded-turn$/)) && method === 'POST') {
    const b = await body();
    const out = await executeGroundedSocialTurn(control, hub, owner, { ...b, space_ref: dec(m[1]!) });
    return done(out);
  }
  if (p === '/v1/social/eval' && method === 'GET') {
    return json(runV3IntelligenceEval());
  }
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/bounties$/)) && method === 'POST') return done(svc.postBounty(owner, dec(m[1]!), await body()), 201);
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/bounties\/([^/]+)\/bids$/)) && method === 'POST') return done(svc.submitBid(owner, dec(m[1]!), dec(m[2]!), await body()), 201);
  if ((m = p.match(/^\/v1\/social\/spaces\/([^/]+)\/bounties\/([^/]+)\/pick$/)) && method === 'POST') return done(svc.pickBid(owner, dec(m[1]!), dec(m[2]!), await body()));
  if ((m = p.match(/^\/v1\/social\/bots\/([^/]+)\/genome$/))) {
    const ref = dec(m[1]!);
    if (method === 'GET') { const g = svc.genome(owner, ref); return json({ schema: 'assistant.bot_genome.v1', genome: svc.genomeView(g, svc.isLocked(owner)) }, 200, { etag: etagOf(g.revision) }); }
    if (method === 'PATCH') { const g = svc.patchGenome(owner, ref, await body(), ifMatch); return done({ schema: 'assistant.bot_genome.v1', genome: svc.genomeView(g, false) }, 200, { etag: etagOf(g.revision) }); }
  }
  if ((m = p.match(/^\/v1\/social\/bots\/([^/]+)\/promotion\/approve$/)) && method === 'POST') {
    const g = svc.approvePromotion(owner, dec(m[1]!));
    return done({ schema: 'assistant.bot_genome.v1', genome: svc.genomeView(g, false), celebrate: 'stamp' });
  }
  if ((m = p.match(/^\/v1\/social\/bots\/([^/]+)\/reconcile$/)) && method === 'POST') return done({ schema: 'assistant.bot_genome.v1', genome: svc.genomeView(svc.reconcileBot(owner, dec(m[1]!)), false) });
  if (p === '/v1/social/watchers') {
    if (method === 'GET') return json(hub.watchers.list(owner, url.searchParams.get('space_ref') ?? undefined));
    if (method === 'POST') {
      const rawText = await request.text();
      let parsed: Record<string, unknown> = {};
      try {
        const v = JSON.parse(rawText || '{}');
        if (isObj(v)) parsed = v;
      } catch {
        throw invalid('Request body must be valid JSON.');
      }
      if (!parsed.idempotency_key && idem) parsed.idempotency_key = idem;
      const sig = request.headers.get('x-pa-signature') ?? undefined;
      const receipt = hub.watchers.ingest(owner, parsed, { rawBody: rawText, signatureHeader: sig });
      if (receipt.status === 'accepted') {
        emitSocialSseEvent(control, owner, 'social.watcher.woke', receipt.event_ref ?? String(parsed.space_ref ?? owner), {
          space_ref: parsed.space_ref,
          source: receipt.source,
          watcher_ref: receipt.watcher_ref,
          event_ref: receipt.event_ref,
          draft_ref: receipt.draft_ref,
          status: 'accepted',
        });
      }
      const status = receipt.status === 'rejected' ? 400 : receipt.status === 'replayed' ? 200 : 201;
      return done(receipt, status);
    }
  }
  if (p === '/v1/social/verifications/preflight' && method === 'POST') {
    return json(evaluateDeliverableChecks(hub, owner, await body()));
  }
  if (p === '/v1/social/verifications') {
    if (method === 'GET') return json(hub.verifier.list(owner, url.searchParams.get('space_ref') ?? undefined));
    if (method === 'POST') {
      const rec = hub.verifier.verify(owner, await body());
      if (rec.verdict === 'needs_human') {
        emitSocialSseEvent(control, owner, 'social.verifier.needs_human', rec.receipt_ref, {
          space_ref: rec.space_ref,
          receipt_ref: rec.receipt_ref,
          target_ref: rec.target_ref,
          failed: rec.failed,
          status: 'needs_human',
        });
      }
      return done(rec, 201);
    }
  }
  if (p === '/v1/social/browser/playbooks' && method === 'GET') {
    return json(hub.copilot.list(owner, url.searchParams.get('space_ref') ?? undefined));
  }
  if (p === '/v1/social/browser/takeover' && method === 'POST') {
    const tko = hub.copilot.requestTakeover(owner, await body());
    emitSocialSseEvent(control, owner, 'social.browser.takeover_pending', tko.takeover_ref, {
      space_ref: tko.space_ref,
      takeover_ref: tko.takeover_ref,
      reason: tko.reason,
      domain: tko.domain,
      status: 'pending',
    });
    return done(tko, 201);
  }
  if ((m = p.match(/^\/v1\/social\/browser\/takeover\/([^/]+)\/resume$/)) && method === 'POST') {
    return done(hub.copilot.resumeTakeover(owner, dec(m[1]!)));
  }
  if (p === '/v1/social/browser/playbooks/synthesize' && method === 'POST') {
    return done(hub.copilot.synthesizePlaybook(owner, await body()), 201);
  }
  if (p === '/v1/social/mirrors') {
    if (method === 'GET') return json(hub.federation.listMirrors(owner, url.searchParams.get('space_ref') ?? undefined));
    if (method === 'POST') return done(hub.federation.createMirror(owner, await body()), 201);
  }
  if ((m = p.match(/^\/v1\/social\/mirrors\/([^/]+)\/digest$/)) && method === 'POST') {
    return json(hub.federation.exportDigest(owner, dec(m[1]!)));
  }
  if ((m = p.match(/^\/v1\/social\/mirrors\/([^/]+)\/ruling$/)) && method === 'POST') {
    const b = await body();
    if (!b.idempotency_key && idem) b.idempotency_key = idem;
    return done(hub.federation.applyMirroredRuling(owner, dec(m[1]!), b));
  }
  if (p === '/v1/social/guest-passes') {
    if (method === 'GET') return json(hub.federation.listGuestPasses(owner, url.searchParams.get('space_ref') ?? undefined));
    if (method === 'POST') return done(hub.federation.issueGuestPass(owner, await body()), 201);
  }
  if ((m = p.match(/^\/v1\/social\/guest-passes\/([^/]+)\/turn$/)) && method === 'POST') {
    const b = await body();
    if (!b.idempotency_key && idem) b.idempotency_key = idem;
    const token = request.headers.get('x-guest-token') ?? (typeof b.pass_token === 'string' ? b.pass_token : undefined);
    const out = hub.federation.postGuestTurn(owner, dec(m[1]!), token, b);
    return done(out, out.replayed ? 200 : 201);
  }
  if ((m = p.match(/^\/v1\/social\/guest-passes\/([^/]+)\/revoke$/)) && method === 'POST') {
    return done(hub.federation.revokeGuestPass(owner, dec(m[1]!)));
  }
  if ((m = p.match(/^\/v1\/social\/groups\/([^/]+)\/messages$/)) && method === 'POST') return done(postGroupMessage(svc, owner, dec(m[1]!), await body()), 201);
  if ((m = p.match(/^\/v1\/social\/groups\/([^/]+)\/orchestration$/)) && method === 'GET') {
    const g = svc.repo.get<Group>('group', dec(m[1]!), owner);
    if (!g) throw notFound('group', dec(m[1]!));
    const locked = svc.isLocked(owner);
    const o = orchView(svc.orch(owner, g.ref));
    return json({ schema: 'assistant.group_orchestration.v1', mode: g.mode, lead_ref: g.lead_bot_ref, ...o, ...(locked ? { pending_ruling: o.pending_ruling ? { ruling_ref: (o.pending_ruling as { ruling_ref: string }).ruling_ref, redacted_preview: '已保护（锁屏）' } : null } : {}), locked });
  }
  if ((m = p.match(/^\/v1\/social\/groups\/([^/]+)\/rulings$/)) && method === 'POST') return done(applyRuling(svc, owner, dec(m[1]!), await body()));

  // ---- market
  if (p === '/v1/market/blueprints' && method === 'GET') return json(svc.listBlueprints(owner));
  if (p === '/v1/market/org-packs' && method === 'GET') return json(svc.listOrgPacks(owner));
  if (p === '/v1/market/import' && method === 'POST') return done(svc.importManifest(owner, await body()), 201);
  if (p === '/v1/market/tryout' && method === 'POST') return json(svc.tryout(owner, await body()));
  if (p === '/v1/market/install' && method === 'POST') {
    if (svc.isLocked(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before installing.', false, 'unlock_device');
    const res = svc.install(owner, idem, await body());
    if (!res.replayed) for (const ref of res.installed_bot_refs as string[]) {
      if (control.store.bots.has(ref)) continue;
      const bot = materializeSocialBot(control, owner, ref);
      if (bot) control.store.emit('bot.created', ref, { bot_ref: ref, owner_ref: owner }, { display_name: bot.display_name, job: bot.job, source: 'market' }, 1);
    }
    return done(res, 201);
  }

  // ---- canvas
  if ((m = p.match(/^\/v1\/canvas\/([^/]+)\/proposals$/)) && method === 'POST') {
    const b = await body();
    if (typeof b.before === 'string' && b.base_text === undefined && b.base_blocks === undefined) b.base_text = b.before;
    if (typeof b.after === 'string' && b.proposed_text === undefined && b.proposed_blocks === undefined) b.proposed_text = b.after;
    const proposal = hub.canvas.propose(owner, dec(m[1]!), b);
    emitSocialSseEvent(control, owner, 'social.canvas.proposal', String(proposal.proposal_ref ?? dec(m[1]!)), {
      canvas_ref: proposal.canvas_ref,
      proposal_ref: proposal.proposal_ref,
      hunk_count: Array.isArray(proposal.hunks) ? proposal.hunks.length : 0,
      ui_block_count: Array.isArray(proposal.ui_blocks) ? proposal.ui_blocks.length : 0,
    });
    return done(proposal, 201);
  }
  if ((m = p.match(/^\/v1\/canvas\/([^/]+)\/hunks\/([^/]+)\/decision$/)) && method === 'POST') {
    const b = await body();
    if (b.decision === undefined && (b.status === 'accepted' || b.status === 'rejected')) b.decision = b.status === 'accepted' ? 'accept' : 'reject';
    return done(hub.canvas.decide(owner, dec(m[1]!), dec(m[2]!), b, ifMatch));
  }
  if ((m = p.match(/^\/v1\/canvas\/([^/]+)\/writeback$/)) && method === 'POST') {
    const result = hub.canvas.writeback(owner, dec(m[1]!), await body(), ifMatch, idem ?? '') as any
    if (result.replayed) return json(result)
    emitSocialSseEvent(control, owner, 'social.canvas.writeback', result.external_write.writeback_ref as string, {
      canvas_ref: result.canvas_ref, writeback_ref: result.external_write.writeback_ref, hunk_count: result.hunks.length, ui_block_count: result.ui_blocks?.length ?? 0,
    })
    return done(result)
  }
  if ((m = p.match(/^\/v1\/canvas\/([^/]+)$/)) && method === 'GET') { const v = hub.canvas.get(owner, dec(m[1]!)); return json(v, 200, { etag: v.etag }); }

  // ---- missions / leases
  if (p === '/v1/missions') {
    if (method === 'GET') return json(hub.missions.list(owner));
    if (method === 'POST') return done(hub.missions.create(owner, await body()), 201);
  }
  if ((m = p.match(/^\/v1\/missions\/([^/]+)(?:\/(complete|unknown|reconcile|verify))?$/))) {
    const ref = dec(m[1]!);
    if (m[2] === 'complete' && method === 'POST') return done(hub.missions.complete(owner, ref, await body()));
    if (m[2] === 'unknown' && method === 'POST') return done(hub.missions.markUnknown(owner, ref));
    if (m[2] === 'reconcile' && method === 'POST') return done(hub.missions.reconcile(owner, ref));
    if (m[2] === 'verify' && method === 'POST') {
      const b = await body();
      const receipt = hub.verifier.verify(owner, { ...b, target_kind: 'mission', target_ref: ref });
      const mission = hub.missions.attachVerification(owner, ref, {
        receipt_ref: receipt.receipt_ref,
        verdict: receipt.verdict,
        reviewer_ref: receipt.reviewer_ref,
        round: receipt.round,
        failed: receipt.failed,
        at: receipt.at,
      });
      return done({ schema: 'assistant.mission_verification.v1', mission, verification: receipt });
    }
    if (!m[2] && method === 'PATCH') return done(hub.missions.patch(owner, ref, await body()));
  }
  if (p === '/v1/leases') {
    if (method === 'GET') return json(hub.missions.listLeases(owner));
    if (method === 'POST') {
      const b = await body();
      if (b.ttl_seconds === undefined && typeof b.expires_in_s === 'number') b.ttl_seconds = b.expires_in_s;
      return done(hub.missions.createLease(owner, b), 201);
    }
  }
  if (p === '/v1/leases/kill' && method === 'POST') return done(hub.missions.kill(owner, await body()));
  if ((m = p.match(/^\/v1\/leases\/([^/]+)\/use$/)) && method === 'POST') return done(hub.missions.useLease(owner, dec(m[1]!)));

  // ---- rhythm / taste / playbooks
  if (p === '/v1/rhythm/brief' && method === 'GET') {
    const space = url.searchParams.get('space_ref');
    if (!space) throw invalid('space_ref is required', { field: 'space_ref' });
    return done(hub.rhythm.brief(owner, space, url.searchParams.get('kind') ?? 'morning'));
  }
  if (p === '/v1/taste/rules') {
    if (method === 'GET') return json(hub.taste.list(owner, url.searchParams.get('status') ?? undefined));
    if (method === 'POST') return done(hub.taste.create(owner, await body()), 201);
  }
  if ((m = p.match(/^\/v1\/taste\/rules\/([^/]+)\/pinax-propose$/)) && method === 'POST') {
    return done(await bridgeTasteRuleToPinax(hub, owner, dec(m[1]!)));
  }
  if ((m = p.match(/^\/v1\/taste\/rules\/([^/]+)$/)) && method === 'PATCH') {
    const b = await body();
    if (b.propose_pinax_promotion === undefined && typeof b.promote_to_pinax === 'boolean') b.propose_pinax_promotion = b.promote_to_pinax;
    return done(hub.taste.patch(owner, dec(m[1]!), b, ifMatch));
  }
  if (p === '/v1/playbooks/extract' && method === 'POST') {
    const lookup = (ref: string) => {
      const run = control.store.runs.get(ref) as unknown as { owner_ref?: string; status: string; summary?: string; title?: string } | undefined;
      return run && run.owner_ref === owner ? { status: run.status, summary: run.summary ?? run.title } : undefined;
    };
    return json(hub.rhythm.extractPlaybook(owner, await body(), lookup), 201);
  }
  return undefined;
}
