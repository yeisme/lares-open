import { afterAll, describe, expect, test } from 'bun:test';
import { boot } from './harness.js';

const t = boot();
const { call } = t;
afterAll(() => t.stop());
const code = (r: any) => r.j?.error?.code ?? r.j?.code;

describe('serendipity spending switch', () => {
  test('default on, off skips without spending, If-Match honoured, back on resumes', async () => {
    const sp = await t.newSpace('company');
    const snap = await call(`/v1/social/spaces/${sp.ref}`);
    expect(snap.j.space.serendipity_enabled).toBe(true);
    const stale = await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { serendipity_enabled: false }, { 'if-match': '"r999"' });
    expect(stale.status).toBe(412);
    const off = await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { serendipity_enabled: false }, { 'if-match': `"r${snap.j.space.revision}"` });
    expect(off.status).toBe(200);
    expect(off.j.space.serendipity_enabled).toBe(false);
    expect(off.headers.get('etag')).toBe(`"r${off.j.space.revision}"`);
    const bad = await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { serendipity_enabled: 'no' });
    expect(bad.status).toBe(400);
    const tick = await call(`/v1/social/spaces/${sp.ref}/serendipity/tick`, 'POST');
    expect(tick.status).toBe(200);
    expect(tick.j).toMatchObject({ skipped: true, spent: false, reason: 'serendipity_paused', count: 0 });
    const on = await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { serendipity_enabled: true });
    expect(on.j.space.serendipity_enabled).toBe(true);
    const tick2 = await call(`/v1/social/spaces/${sp.ref}/serendipity/tick`, 'POST');
    expect(tick2.j.skipped).toBeUndefined();
  });
  test('emits social.changed', async () => {
    const sp = await t.newSpace('family');
    const seen: any[] = [];
    const orig = t.hub.svc.onChanged;
    t.hub.svc.onChanged = (o, ev) => { seen.push(ev); orig(o, ev); };
    await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { serendipity_enabled: false });
    t.hub.svc.onChanged = orig;
    expect(seen.some((e) => e.space_ref === sp.ref)).toBe(true);
  });
});

describe('overtime grant', () => {
  const setup = async () => {
    const sp = await t.newSpace('company');
    const bot = sp.roster[0]!.ref as string;
    const got = await call(`/v1/social/bots/${bot}/genome`);
    await call(`/v1/social/bots/${bot}/genome`, 'PATCH', { compensation_guard: { daily_budget_units: 20 } }, { 'if-match': got.headers.get('etag')! });
    return { sp, bot, url: `/v1/social/spaces/${sp.ref}/bots/${bot}/overtime-grant` };
  };
  test('needs Idempotency-Key, validates units, locked is 423', async () => {
    const { url } = await setup();
    expect(code(await call(url, 'POST', { extra_units: 5 }))).toBe('idempotency_key_required');
    expect((await call(url, 'POST', { extra_units: 0 }, { 'idempotency-key': 'k0' })).status).toBe(400);
    expect((await call(url, 'POST', { extra_units: 1.5 }, { 'idempotency-key': 'k0' })).status).toBe(400);
    t.lock(true);
    const locked = await call(url, 'POST', { extra_units: 5 }, { 'idempotency-key': 'k1' });
    t.lock(false);
    expect(locked.status).toBe(423);
  });
  test('grants, replays idempotently, conflicts on different payload, bounded at +100%', async () => {
    const { bot, sp, url } = await setup();
    const a = await call(url, 'POST', { extra_units: 12 }, { 'idempotency-key': 'k-a' });
    expect(a.status).toBe(201);
    expect(a.j).toMatchObject({ granted_units: 12, overtime_units: 12, base_limit_units: 20, limit_units: 32, max_overtime_units: 20, replayed: false });
    const again = await call(url, 'POST', { extra_units: 12 }, { 'idempotency-key': 'k-a' });
    expect(again.status).toBe(200);
    expect(again.j).toMatchObject({ replayed: true, overtime_units: 12 });
    expect(code(await call(url, 'POST', { extra_units: 3 }, { 'idempotency-key': 'k-a' }))).toBe('idempotency_conflict');
    expect(code(await call(url, 'POST', { extra_units: 9 }, { 'idempotency-key': 'k-b' }))).toBe('overtime_cap_exceeded');
    const ok = await call(url, 'POST', { extra_units: 8 }, { 'idempotency-key': 'k-b2' });
    expect(ok.j.limit_units).toBe(40);
    const budget = await call(`/v1/social/spaces/${sp.ref}/budget`);
    const row = budget.j.bots.find((b: any) => b.bot_ref === bot);
    expect(row).toMatchObject({ limit_units: 40, base_limit_units: 20, overtime_units: 20 });
  });
  test('unknown bot 404 and other owner cannot grant', async () => {
    const { sp, url } = await setup();
    expect((await call(`/v1/social/spaces/${sp.ref}/bots/nope/overtime-grant`, 'POST', { extra_units: 1 }, { 'idempotency-key': 'z' })).status).toBe(404);
    const other = boot('mallory');
    const r = await other.call(url, 'POST', { extra_units: 1 }, { 'idempotency-key': 'z' });
    other.stop();
    expect(r.status).toBe(404);
  });
  test('grant resumes an exhausted bot and reopens the pending request', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0];
    const lead = sp.roster.find((b) => b.ref === g.lead_bot_ref) ?? sp.roster[0];
    const got = await call(`/v1/social/bots/${lead.ref}/genome`);
    await call(`/v1/social/bots/${lead.ref}/genome`, 'PATCH', { compensation_guard: { daily_budget_units: 0 } }, { 'if-match': got.headers.get('etag')! });
    await call(`/v1/social/groups/${g.ref}/messages`, 'POST', { text: 'hello', mentions: [lead.ref] });
    const before = await call(`/v1/social/groups/${g.ref}/orchestration`);
    expect(before.j.overtime_requests.some((r: any) => r.status === 'pending')).toBe(true);
    const grant = await call(`/v1/social/spaces/${sp.ref}/bots/${lead.ref}/overtime-grant`, 'POST', { extra_units: 5 }, { 'idempotency-key': 'resume' });
    expect(grant.status).toBe(201);
    const gen = await call(`/v1/social/bots/${lead.ref}/genome`);
    expect(gen.j.genome.duty).toBe('on');
    const after = await call(`/v1/social/groups/${g.ref}/orchestration`);
    expect(after.j.overtime_requests.every((r: any) => r.status !== 'pending')).toBe(true);
  });
});

describe('mission completion evidence', () => {
  const mk = async () => (await call('/v1/missions', 'POST', { title: 'ship it' })).j.mission_id as string;
  test('refuses done without evidence or checklist, stable codes', async () => {
    const id = await mk();
    expect(code(await call(`/v1/missions/${id}`, 'PATCH', { state: 'done' }))).toBe('completion_evidence_required');
    expect(code(await call(`/v1/missions/${id}/complete`, 'POST', {}))).toBe('completion_evidence_required');
    expect(code(await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { checklist_confirmed: true } }))).toBe('completion_evidence_required');
    expect(code(await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { note: 'done' } }))).toBe('completion_checklist_required');
    expect(code(await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { note: 'done', checklist_confirmed: 'yes' } }))).toBe('completion_checklist_required');
    expect((await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { link: 'javascript:alert(1)', checklist_confirmed: true } })).status).toBe(400);
    const list = await call('/v1/missions');
    expect(list.j.missions.find((m: any) => m.mission_id === id).state).toBe('open');
  });
  test('stores artifact/link/note evidence and shows it', async () => {
    const id = await mk();
    const r = await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { artifact_ref: 'art_1', link: 'https://example.com/pr/1', note: 'merged', checklist_confirmed: true } });
    expect(r.status).toBe(200);
    expect(r.j.state).toBe('done');
    expect(r.j.completion_evidence).toMatchObject({ artifact_ref: 'art_1', link: 'https://example.com/pr/1', note: 'merged', checklist_confirmed: true });
    const list = await call('/v1/missions');
    expect(list.j.missions.find((m: any) => m.mission_id === id).completion_evidence.artifact_ref).toBe('art_1');
  });
  test('each single evidence kind suffices', async () => {
    for (const ev of [{ artifact_ref: 'a' }, { link: 'https://x.test/y' }, { note: 'n' }]) {
      const id = await mk();
      expect((await call(`/v1/missions/${id}/complete`, 'POST', { evidence: { ...ev, checklist_confirmed: true } })).status).toBe(200);
    }
  });
});
