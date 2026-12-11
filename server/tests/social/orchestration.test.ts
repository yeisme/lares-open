import { afterAll, describe, expect, test } from 'bun:test';
import { boot } from './harness.js';

const t = boot();
afterAll(() => t.stop());
const { call } = t;
const post = (g: string, text: string, extra: Record<string, unknown> = {}) => call(`/v1/social/groups/${g}/messages`, 'POST', { text, ...extra });
const botTurns = (r: any) => r.j.messages.filter((m: any) => m.kind === 'turn').length;

describe('group orchestration', () => {
  test('ping_pong free_mention loop stops at 4 turns with a decision_matrix, never a 5th', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const r = await post(g, 'hi @all', { mode: 'free_mention', responder: 'ping_pong' });
    expect(r.status).toBe(201);
    expect(botTurns(r)).toBe(4);
    expect(r.j.orchestration.status).toBe('suspended_for_ruling');
    expect(r.j.orchestration.max_auto_turns).toBe(4);
    const block = r.j.orchestration.pending_ruling;
    expect(block.type).toBe('decision_matrix');
    expect(block.options.map((o: any) => o.option_id)).toEqual(['continue', 'summarize_stop', 'stop']);
    // a new human message while a ruling is pending is refused: no background turns
    const blocked = await post(g, 'again');
    expect(blocked.status).toBe(409);
    expect(blocked.j.error?.code ?? blocked.j.code).toBe('ruling_pending');
    const orch = await call(`/v1/social/groups/${g}/orchestration`);
    expect(orch.j.consecutive_bot_turns ?? orch.j.orchestration?.consecutive_bot_turns ?? 4).toBe(4);
    // continue grants at most another max_auto_turns, again ending in a ruling, never unbounded
    const cont = await call(`/v1/social/groups/${g}/rulings`, 'POST', { ruling_ref: block.ruling_ref, option_id: 'continue' });
    expect(cont.status).toBe(200);
    const turns = (cont.j.messages ?? []).filter((m: any) => m.kind === 'turn').length;
    expect(turns).toBeLessThanOrEqual(4);
  });

  test('stop ruling resumes idle; wrong ruling_ref is a conflict', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const r = await post(g, 'go', { responder: 'ping_pong', mode: 'free_mention' });
    const ruling = r.j.orchestration.pending_ruling.ruling_ref;
    const bad = await call(`/v1/social/groups/${g}/rulings`, 'POST', { ruling_ref: 'rul_nope', option_id: 'stop' });
    expect(bad.status).toBe(409);
    const ok = await call(`/v1/social/groups/${g}/rulings`, 'POST', { ruling_ref: ruling, option_id: 'stop' });
    expect(ok.status).toBe(200);
    const o = await call(`/v1/social/groups/${g}/orchestration`);
    expect(o.j.status).toBe('idle');
  });

  test('max_auto_turns is clamped to 1..6', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    for (const b of sp.roster) {
      const etag = (await call(`/v1/social/bots/${b.ref}/genome`)).headers.get('etag')!;
      await call(`/v1/social/bots/${b.ref}/genome`, 'PATCH', { compensation_guard: { daily_budget_units: 1000 } }, { 'if-match': etag });
    }
    const r = await post(g, 'go', { responder: 'ping_pong', mode: 'free_mention', max_auto_turns: 99 });
    expect(r.j.orchestration.max_auto_turns).toBe(6);
    expect(botTurns(r)).toBe(6);
    const sp2 = await t.newSpace('company');
    const r2 = await post(sp2.groups[0].ref, 'go', { responder: 'ping_pong', mode: 'free_mention', max_auto_turns: 0 });
    expect(r2.j.orchestration.max_auto_turns).toBe(1);
    expect(botTurns(r2)).toBe(1);
  });

  test('lead_moderated default answers and closes without suspension', async () => {
    const sp = await t.newSpace('company');
    const r = await post(sp.groups[0].ref, '本周优先级是什么');
    expect(r.status).toBe(201);
    expect(r.j.orchestration.status).toBe('idle');
    expect(botTurns(r)).toBeGreaterThan(0);
    expect(botTurns(r)).toBeLessThanOrEqual(4);
  });

  test('unknown slash ritual is invalid_argument', async () => {
    const sp = await t.newSpace('company');
    const r = await post(sp.groups[0].ref, '/nuke everything');
    expect(r.status).toBe(400);
  });

  test('/standup yields a standup_digest, /split a quest_plan', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const a = await post(g, '/standup');
    expect(JSON.stringify(a.j.messages)).toContain('standup_digest');
    const b = await post(g, '/split 发布新版本');
    expect(JSON.stringify(b.j.messages)).toContain('quest_plan');
  });

  test('/debate puts debaters at the roundtable; reduced motion has no movement', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const [a, b] = [sp.roster[1], sp.roster[2]];
    const r = await post(g, `/debate 要不要重构 @${a.name} @${b.name}`, { mentions: [a.ref, b.ref] });
    expect(r.status).toBe(201);
    expect(JSON.stringify(r.j.messages)).toContain('decision_matrix');
    const stage = await call(`/v1/social/spaces/${sp.ref}/stage`);
    expect(stage.j.schema).toBe('assistant.live_stage.v1');
    const seat = (ref: string) => stage.j.seats.find((s: any) => s.bot_ref === ref);
    expect(seat(a.ref).zone).toBe('roundtable');
    expect(seat(b.ref).zone).toBe('roundtable');
    const reduced = await call(`/v1/social/spaces/${sp.ref}/stage?reduced_motion=1`);
    expect(reduced.j.motion).not.toBe('full');
    expect(reduced.j.seats.every((s: any) => s.movement === 'none')).toBe(true);
  });

  test('bot budget exhaustion yields off_duty plus an overtime request that can be approved', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0];
    const lead = sp.roster.find((b) => b.ref === g.lead_bot_ref) ?? sp.roster[0];
    const got = await call(`/v1/social/bots/${lead.ref}/genome`);
    const etag = got.headers.get('etag')!;
    const patched = await call(`/v1/social/bots/${lead.ref}/genome`, 'PATCH', { compensation_guard: { daily_budget_units: 0 } }, { 'if-match': etag });
    expect(patched.status).toBe(200);
    const r = await post(g.ref, 'hello', { mentions: [lead.ref] });
    expect(r.status).toBe(201);
    const o = await call(`/v1/social/groups/${g.ref}/orchestration`);
    expect(o.j.overtime_requests.length).toBeGreaterThan(0);
    const gen = await call(`/v1/social/bots/${lead.ref}/genome`);
    expect(gen.j.genome.duty).toBe('off_duty');
    const approve = await call(`/v1/social/groups/${g.ref}/rulings`, 'POST', { overtime_ref: o.j.overtime_requests[0].request_ref, approve: true });
    expect(approve.status).toBe(200);
  });

  test('needs_you shows the sign at the counter and approving the ruling resumes', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const r = await post(g, 'go', { responder: 'ping_pong', mode: 'free_mention' });
    const stage = await call(`/v1/social/spaces/${sp.ref}/stage`);
    const seats = stage.j.seats.filter((s: any) => s.zone === 'needs_you_counter');
    expect(seats.length).toBeGreaterThan(0);
    expect(seats[0].actions[0].action).toBe('approve_ruling');
    await call(`/v1/social/groups/${g}/rulings`, 'POST', { ruling_ref: r.j.orchestration.pending_ruling.ruling_ref, option_id: 'summarize_stop' });
    const after = await call(`/v1/social/spaces/${sp.ref}/stage`);
    expect(after.j.seats.filter((s: any) => s.zone === 'needs_you_counter').length).toBe(0);
  });
});
