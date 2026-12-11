// @ts-nocheck -- imports client TS sources (bundler resolution); executed by bun test only.
/** Wire-compat part 2: group orchestration, market, canvas, missions/leases, rhythm, taste, playbooks. */
import { afterAll, describe, expect, test } from 'bun:test';
import { HttpSocialWorkosTransport } from '@pa/api-client';
import { sealManifest } from '../../../packages/contracts/src/social-workos';
import { boot } from './harness.js';

const t = boot('yeisme');
afterAll(() => t.stop());
const api = new HttpSocialWorkosTransport(`http://localhost:${t.server.port}`);
let n = 0;
const k = () => `flow_${++n}_${Math.random().toString(36).slice(2, 8)}`;

describe('group orchestration', () => {
  test('standup, 4-turn cap ruling card, ruling without ruling_ref', async () => {
    const sp = await api.createSpace({ archetype: 'company', idempotencyKey: k() });
    const grp = (await t.call(`/v1/social/spaces/${sp.space_ref}`)).j.groups[0].ref as string;
    const r = await api.postGroupMessage({ groupRef: grp, text: '/standup', idempotencyKey: k() });
    expect(r.messages.length).toBeGreaterThan(0);
    expect(r.messages.every((m) => m.kind === 'bot')).toBe(true);
    const digest = r.blocks.find((b) => b.type === 'standup_digest');
    expect(digest).toBeTruthy();
    expect(r.orchestration.max_auto_turns).toBe(4);
    // force the cap with a discussion that exceeds it
    let o = await api.postGroupMessage({ groupRef: grp, text: '/debate 是否上线 @' + sp.roster[0]!.role_title, idempotencyKey: k() }).catch(() => null);
    o ??= await api.postGroupMessage({ groupRef: grp, text: '/split 做一个完整发布计划并逐项评审', idempotencyKey: k() });
    const orch = await api.getOrchestration(grp);
    expect(orch.auto_turn_count).toBeLessThanOrEqual(orch.max_auto_turns);
    if (orch.state === 'suspended_for_ruling') {
      const card = o.blocks.find((b) => b.type === 'decision_matrix');
      expect(card && card.type === 'decision_matrix' && card.options.length).toBeGreaterThan(0);
      const after = await api.postRuling({ groupRef: grp, optionId: 'stop', idempotencyKey: k() });
      expect(after.state).not.toBe('suspended_for_ruling');
    }
  });
});

describe('market', () => {
  test('blueprints/packs verify digests; tryout; install into space; import malicious -> 400', async () => {
    const bps = await api.listBlueprints();
    const packs = await api.listOrgPacks();
    expect(bps.length).toBeGreaterThanOrEqual(18);
    expect(packs.length).toBe(4);
    const tr = await api.tryout({ blueprint_id: bps[0]!.blueprint_id });
    expect(tr.writes).toBe(0);
    expect(tr.blueprint.blueprint_id).toBe(bps[0]!.blueprint_id);
    const sp = await api.createSpace({ archetype: 'company', idempotencyKey: k() });
    const key = k();
    const ins = await api.install({ blueprint_id: 'bp_harsh_reviewer', space_ref: sp.space_ref, daily_budget_units: 30, idempotencyKey: key });
    expect(ins.installed_bot_refs.length).toBe(1);
    expect(ins.space.roster.length).toBe(sp.roster.length + 1);
    expect((await api.install({ blueprint_id: 'bp_harsh_reviewer', space_ref: sp.space_ref, daily_budget_units: 30, idempotencyKey: key })).replayed).toBe(true);
    const pk = await api.install({ pack_id: packs[0]!.pack_id, space_ref: sp.space_ref, daily_budget_units: 20, idempotencyKey: k() });
    expect(pk.space.roster.length).toBeGreaterThan(ins.space.roster.length);
    const good = sealManifest({ schema: 'assistant.marketplace.v1', kind: 'bot_blueprint', blueprint_id: 'bp_compat_import', name: '导入员', role_title: '导入员', summary: '', archetype: 'executor', tone: 'warm_supportive', station_prop: 'executive_desk', space_archetypes: ['company'], model_tier: 'fast_daily', skill_refs: [], mcp_tool_scopes: [], connector_refs: [], permissions: [] });
    const imp = await api.importManifest({ json: good, idempotencyKey: k() });
    expect(imp.kind).toBe('bot_blueprint');
    await expect(api.importManifest({ json: { ...good, script: 'rm -rf /' }, idempotencyKey: k() })).rejects.toMatchObject({ payload: { status: 400 } });
  });
});

describe('canvas, missions, rhythm, taste, playbooks', () => {
  test('canvas propose + accept/reject with If-Match', async () => {
    const c = await api.proposeCanvas({ docRef: 'doc_compat', before: '第一段\n\n第二段\n\n第三段', after: '第一段改\n\n第二段\n\n第三段改' });
    expect(c.hunks.length).toBe(2);
    const a = await api.decideHunk({ docRef: 'doc_compat', hunkId: c.hunks[0]!.hunk_id, status: 'accepted', ifMatch: c.etag });
    expect(a.hunks[0]!.status).toBe('accepted');
    const r = await api.decideHunk({ docRef: 'doc_compat', hunkId: c.hunks[1]!.hunk_id, status: 'rejected', reason: '太啰嗦', ifMatch: a.etag });
    expect(r.hunks[1]!.status).toBe('rejected');
    expect(r.hunks[1]!.reject_reason).toBe('太啰嗦');
  });

  test('mission, lease, kill, brief, taste, serendipity', async () => {
    const msp = await api.createSpace({ archetype: 'company', idempotencyKey: k() });
    const m = await api.createMission({ title: '周报', contributors: [{ ref: msp.roster[0]!.bot_ref, kind: 'bot', role: '执行' }], idempotencyKey: k() });
    expect(m.mission_id).toMatch(/^mission_/);
    expect(m.accountable_ref).toBe('me');
    expect((await api.listMissions()).some((x) => x.mission_id === m.mission_id)).toBe(true);
    const lease = await api.createLease({ expires_in_s: 600, max_uses: 3, idempotencyKey: k() });
    expect(lease.killed).toBe(false);
    expect(lease.max_uses).toBe(3);
    expect((await api.killLeases()).killed).toBeGreaterThanOrEqual(1);
    const sp = await api.createSpace({ archetype: 'family', idempotencyKey: k() });
    const brief = await api.getBrief({ spaceRef: sp.space_ref, kind: 'morning' });
    expect(brief.items.length).toBeGreaterThan(0);
    const rule = await api.createTasteRule({ text: '结论先行', idempotencyKey: k() });
    expect(rule.status).toBe('active');
    const p = await api.patchTasteRule({ ruleId: rule.rule_id, patch: { promote_to_pinax: true } });
    expect(p.pinax_promotion?.status).toBe('proposed');
    const tick = await api.serendipityTick(sp.space_ref);
    expect(['created', 'no_idle_pair', 'budget_zero']).toContain(tick.reason);
  });

  test('playbook extraction maps steps to strings', async () => {
    const sp = await api.createSpace({ archetype: 'company', idempotencyKey: k() });
    const grp = (await t.call(`/v1/social/spaces/${sp.space_ref}`)).j.groups[0].ref as string;
    await api.postGroupMessage({ groupRef: grp, text: '/standup', idempotencyKey: k() });
    const pb = await api.extractPlaybook({ source_ref: grp, source_kind: 'group', idempotencyKey: k() });
    expect(pb.playbook_id).not.toBe('playbook_unknown');
    expect(pb.steps.length).toBeGreaterThan(0);
  });
});
