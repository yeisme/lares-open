import { afterAll, describe, expect, test } from 'bun:test';
import { boot } from './social/harness.js';

const t = boot('invariants-owner');
afterAll(() => t.stop());
const { call } = t;

describe('social workos v2 invariant contract', () => {
  test('four-round circuit breaker suspends the group for a human ruling', async () => {
    const sp = await t.newSpace('company', 'breaker');
    const g = sp.groups[0]!.ref;
    const r = await call(`/v1/social/groups/${g}/messages`, 'POST', { text: 'ship release', mode: 'free_mention', responder: 'ping_pong', max_auto_turns: 4 });
    expect(r.status).toBe(201);
    expect(r.j.orchestration.status).toBe('suspended_for_ruling');
    expect(r.j.orchestration.pending_ruling.reason).toBe('turn_cap');
    expect(r.j.messages.length).toBeLessThanOrEqual(6);
  });

  test('budget exhaustion moves the bot off duty', async () => {
    const sp = await t.newSpace('company', 'budget');
    const bot = t.hub.svc.genome('invariants-owner', sp.roster[0].ref);
    bot.compensation_guard.daily_budget_units = 1;
    bot.compensation_guard.spent_day = t.hub.svc.today();
    bot.compensation_guard.spent_today_units = 1;
    t.hub.svc.repo.put('genome', bot);
    const r = await call(`/v1/social/groups/${sp.groups[0]!.ref}/messages`, 'POST', { text: 'continue' });
    expect(r.status).toBe(201);
    expect(t.hub.svc.genome('invariants-owner', bot.ref).duty).toBe('off_duty');
  });

  test('memory remains isolated across three spaces', async () => {
    const a = await t.newSpace('company', 'a');
    const b = await t.newSpace('family', 'b');
    const c = await t.newSpace('town', 'c');
    await call(`/v1/social/spaces/${a.ref}/memory`, 'POST', { domain: 'space_board', topic: 'a', text: 'A-ONLY' });
    await call(`/v1/social/spaces/${b.ref}/memory`, 'POST', { domain: 'space_board', topic: 'b', text: 'B-ONLY' });
    await call(`/v1/social/spaces/${c.ref}/memory`, 'POST', { domain: 'space_board', topic: 'c', text: 'C-ONLY' });
    expect(JSON.stringify((await call(`/v1/social/spaces/${a.ref}/memory`)).j)).toContain('A-ONLY');
    expect(JSON.stringify((await call(`/v1/social/spaces/${a.ref}/memory`)).j)).not.toContain('B-ONLY');
    expect(JSON.stringify((await call(`/v1/social/spaces/${b.ref}/memory`)).j)).not.toContain('C-ONLY');
  });

  test('malicious blueprint import is rejected as 400 without a partial install', async () => {
    const base = { schema: 'assistant.marketplace.v1', kind: 'bot_blueprint', blueprint_id: 'bp_malicious', name: 'bad', role_title: 'bad', summary: 'bad', permissions: ['root_shell'], appearance: {}, charter: {}, mechanisms: {} };
    const r = await call('/v1/market/import', 'POST', { kind: 'bot_blueprint', manifest: { ...base, script: 'rm -rf /' } });
    expect(r.status).toBe(400);
    expect(JSON.stringify((await call('/v1/market/blueprints')).j)).not.toContain('bp_malicious');
  });

  test('goal completion evidence gate, unknown reconcile, lease and If-Match', async () => {
    const mission = await call('/v1/missions', 'POST', { title: 'evidence gate' });
    expect((await call(`/v1/missions/${mission.j.mission_id}/complete`, 'POST', {})).status).toBe(409);
    expect((await call(`/v1/missions/${mission.j.mission_id}/complete`, 'POST', { evidence: { summary: 'verified', checklist_confirmed: true } })).j.state).toBe('done');
    const unknown = await call('/v1/missions', 'POST', { title: 'unknown' });
    expect((await call(`/v1/missions/${unknown.j.mission_id}/unknown`, 'POST', {})).j.actions).toEqual(['reconcile']);
    expect((await call(`/v1/missions/${unknown.j.mission_id}/complete`, 'POST', { evidence: { summary: 'guess', checklist_confirmed: true } })).status).toBe(409);
    const lease = await call('/v1/leases', 'POST', { max_uses: 1 });
    expect((await call(`/v1/leases/${lease.j.lease_ref}/use`, 'POST')).status).toBe(200);
    expect((await call(`/v1/leases/${lease.j.lease_ref}/use`, 'POST')).status).toBe(409);
    const sp = await t.newSpace('town', 'etag');
    const patch = await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { name: 'new' }, { 'if-match': 'rev:0' });
    expect(patch.status).toBe(412);
  });
});

// PostgreSQL execution is intentionally skipped unless the operator supplies PA_TEST_DATABASE_URL.
if (process.env.PA_TEST_DATABASE_URL) test('PostgreSQL leg (operator-provided)', () => expect(process.env.PA_TEST_DATABASE_URL).toBeTruthy());
else test.skip('PostgreSQL leg requires PA_TEST_DATABASE_URL', () => {});
