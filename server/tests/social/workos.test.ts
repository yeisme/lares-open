import { afterAll, describe, expect, test } from 'bun:test';
import { boot } from './harness.js';

const t = boot();
afterAll(() => t.stop());
const { call } = t;
const REDACTED = '已保护（锁屏）';

describe('canvas', () => {
  test('accept hunk 1, reject hunk 2 with reason: merge, taste rule, preference_nudge, stale If-Match 412', async () => {
    const base = ['第一段 原文', '第二段 保持', '第三段 原文'];
    const prop = await call('/v1/canvas/doc1/proposals', 'POST', { base_blocks: base, proposed_blocks: ['第一段 改写', '第二段 保持', '第三段 改写'], mention: 'bot_canvas' });
    expect(prop.status).toBe(201);
    expect(prop.j.hunks.length).toBe(2);
    const [h1, h2] = prop.j.hunks;
    const etag0 = prop.j.etag;
    const a = await call(`/v1/canvas/doc1/hunks/${h1.hunk_id}/decision`, 'POST', { decision: 'accept' }, { 'if-match': etag0 });
    expect(a.status).toBe(200);
    const stale = await call(`/v1/canvas/doc1/hunks/${h2.hunk_id}/decision`, 'POST', { decision: 'reject', reason: '太啰嗦' }, { 'if-match': etag0 });
    expect(stale.status).toBe(412);
    const noHeader = await call(`/v1/canvas/doc1/hunks/${h2.hunk_id}/decision`, 'POST', { decision: 'reject' });
    expect(noHeader.status).toBe(428);
    const r = await call(`/v1/canvas/doc1/hunks/${h2.hunk_id}/decision`, 'POST', { decision: 'reject', reason: '太啰嗦' }, { 'if-match': a.j.etag });
    expect(r.status).toBe(200);
    expect(r.j.text).toBe('第一段 改写\n\n第二段 保持\n\n第三段 原文');
    expect(r.j.ui_blocks.some((b: any) => b.type === 'preference_nudge')).toBe(true);
    expect(r.j.taste_rule.source).toBe('canvas_reject');
    const again = await call(`/v1/canvas/doc1/hunks/${h2.hunk_id}/decision`, 'POST', { decision: 'accept' }, { 'if-match': r.j.etag });
    expect(again.status).toBe(409);
    const rules = await call('/v1/taste/rules');
    expect(rules.j.rules.some((x: any) => x.source === 'canvas_reject' && x.status === 'proposed')).toBe(true);
  });

  test('secrets are stripped from proposals', async () => {
    const r = await call('/v1/canvas/doc2/proposals', 'POST', { base_blocks: ['a'], proposed_blocks: ['a sk-abcdefghijklmnopqrstuvwxyz123456'] });
    expect(JSON.stringify(r.j)).not.toContain('sk-abcdefghijklmnop');
  });
});

describe('taste', () => {
  test('create, patch with If-Match, pinax promotion needs active rule', async () => {
    const c = await call('/v1/taste/rules', 'POST', { text: '少用感叹号', status: 'proposed', source: 'manual' });
    expect(c.status).toBe(201);
    const id = c.j.rule_id;
    const early = await call(`/v1/taste/rules/${id}`, 'PATCH', { propose_pinax_promotion: true });
    expect(early.status).toBe(409);
    const act = await call(`/v1/taste/rules/${id}`, 'PATCH', { status: 'active' }, { 'if-match': c.j.etag });
    expect(act.status).toBe(200);
    const stale = await call(`/v1/taste/rules/${id}`, 'PATCH', { text: 'x' }, { 'if-match': c.j.etag });
    expect(stale.status).toBe(412);
    const pro = await call(`/v1/taste/rules/${id}`, 'PATCH', { propose_pinax_promotion: true });
    expect(pro.j.pinax_promotion.status).toBe('proposed');
  });
});

describe('missions and leases', () => {
  test('accountable_ref must be me; completion needs evidence', async () => {
    const bad = await call('/v1/missions', 'POST', { title: 'x', accountable_ref: 'bot_1' });
    expect(bad.status).toBe(400);
    const m = await call('/v1/missions', 'POST', { title: 'ship it' });
    expect(m.status).toBe(201);
    expect(m.j.accountable_ref).toBe('me');
    const patch = await call(`/v1/missions/${m.j.mission_id}`, 'PATCH', { state: 'done' });
    expect(patch.status).toBe(409);
    const noEv = await call(`/v1/missions/${m.j.mission_id}/complete`, 'POST', {});
    expect(noEv.status).toBe(409);
    const ok = await call(`/v1/missions/${m.j.mission_id}/complete`, 'POST', { evidence: { summary: 'merged', checklist_confirmed: true } });
    expect(ok.j.state).toBe('done');
  });

  test('unknown outcome only reconciles', async () => {
    const m = await call('/v1/missions', 'POST', { title: 'unsure' });
    const u = await call(`/v1/missions/${m.j.mission_id}/unknown`, 'POST', {});
    expect(u.j.actions).toEqual(['reconcile']);
    const c = await call(`/v1/missions/${m.j.mission_id}/complete`, 'POST', { evidence: { summary: 'guess', checklist_confirmed: true } });
    expect(c.status).toBe(409);
    const rec = await call(`/v1/missions/${m.j.mission_id}/reconcile`, 'POST', {});
    expect(rec.j.unknown_outcome).toBe(false);
  });

  test('lease: tier1 only, max_uses, expiry, kill', async () => {
    const t2 = await call('/v1/leases', 'POST', { scope: 'external_write' });
    expect(t2.status).toBe(400);
    const l = await call('/v1/leases', 'POST', { ttl_seconds: 120, max_uses: 2 });
    expect(l.status).toBe(201);
    const ref = l.j.lease_ref;
    expect((await call(`/v1/leases/${ref}/use`, 'POST')).status).toBe(200);
    expect((await call(`/v1/leases/${ref}/use`, 'POST')).status).toBe(200);
    expect((await call(`/v1/leases/${ref}/use`, 'POST')).status).toBe(409);
    const l2 = await call('/v1/leases', 'POST', { ttl_seconds: 120, max_uses: 5 });
    const real = t.hub.svc.now;
    t.hub.svc.now = () => new Date(Date.now() + 3 * 3600 * 1000);
    expect((await call(`/v1/leases/${l2.j.lease_ref}/use`, 'POST')).status).toBe(409);
    t.hub.svc.now = real;
    const l3 = await call('/v1/leases', 'POST', {});
    const k = await call('/v1/leases/kill', 'POST', { lease_ref: l3.j.lease_ref });
    expect(k.j.killed).toBe(1);
    expect((await call(`/v1/leases/${l3.j.lease_ref}/use`, 'POST')).status).toBe(409);
  });
});

describe('rhythm and playbooks', () => {
  test('morning brief first open then not; eod; playbook from completed group', async () => {
    const sp = await t.newSpace('company');
    const a = await call(`/v1/rhythm/brief?space_ref=${sp.ref}&kind=morning`);
    expect(a.status).toBe(200);
    expect(a.j.first_open_today).toBe(true);
    expect((await call(`/v1/rhythm/brief?space_ref=${sp.ref}&kind=morning`)).j.first_open_today).toBe(false);
    expect((await call(`/v1/rhythm/brief?space_ref=${sp.ref}&kind=eod`)).status).toBe(200);
    expect((await call(`/v1/rhythm/brief?space_ref=${sp.ref}&kind=noon`)).status).toBe(400);
    expect((await call('/v1/rhythm/brief?kind=morning')).status).toBe(400);
    const g = sp.groups[0].ref;
    await call(`/v1/social/groups/${g}/messages`, 'POST', { text: '规划发布' });
    const pb = await call('/v1/playbooks/extract', 'POST', { source_kind: 'group', source_ref: g });
    expect(pb.status).toBe(201);
    expect(pb.j.persisted).toBe(false);
    expect(pb.j.steps.length).toBeGreaterThan(0);
    const bad = await call('/v1/playbooks/extract', 'POST', { source_kind: 'run', source_ref: 'run_missing' });
    expect(bad.status).toBe(404);
  });
});

describe('locked device', () => {
  test('non-public text is redacted and mutations return 423', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    await call(`/v1/social/groups/${g}/messages`, 'POST', { text: '机密讨论' });
    await call('/v1/canvas/doc3/proposals', 'POST', { base_blocks: ['机密正文'], proposed_blocks: ['机密正文2'] });
    await call('/v1/taste/rules', 'POST', { text: '机密口味' });
    await call('/v1/missions', 'POST', { title: '机密任务' });
    t.lock(true);
    try {
      const snap = await call(`/v1/social/spaces/${sp.ref}`);
      const s = JSON.stringify(snap.j);
      expect(s).not.toContain('机密讨论');
      expect(s).toContain(REDACTED);
      const stage = await call(`/v1/social/spaces/${sp.ref}/stage`);
      expect(JSON.stringify(stage.j)).toContain(REDACTED);
      const canvas = await call('/v1/canvas/doc3');
      expect(canvas.j.text).toBe('');
      expect(canvas.j.redacted_preview).toBe(REDACTED);
      const rules = await call('/v1/taste/rules');
      expect(rules.j.rules.every((r: any) => r.text === '' && r.redacted_preview)).toBe(true);
      const brief = await call(`/v1/rhythm/brief?space_ref=${sp.ref}&kind=morning`);
      expect(JSON.stringify(brief.j)).not.toContain('机密');
      expect(brief.j.locked).toBe(true);
      const missions = await call('/v1/missions');
      expect(JSON.stringify(missions.j)).not.toContain('机密任务');
      expect((await call(`/v1/social/groups/${g}/messages`, 'POST', { text: 'x' })).status).toBe(423);
      expect((await call('/v1/canvas/doc3/proposals', 'POST', { instruction: 'x' })).status).toBe(423);
      expect((await call('/v1/taste/rules', 'POST', { text: 'x' })).status).toBe(423);
      expect((await call('/v1/missions', 'POST', { title: 'x' })).status).toBe(423);
      expect((await call('/v1/market/install', 'POST', { pack_ref: 'p' }, { 'idempotency-key': 'k' })).status).toBe(423);
      const gen = await call(`/v1/social/bots/${sp.roster[0].ref}/genome`);
      expect(gen.j.genome.redacted_preview).toBe(REDACTED);
    } finally {
      t.lock(false);
    }
  });
});
