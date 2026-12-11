import { afterAll, describe, expect, test } from 'bun:test';
import { boot } from './harness.js';

const t = boot();
afterAll(() => t.stop());
const { call } = t;
const post = (g: string, text: string, extra: Record<string, unknown> = {}) => call(`/v1/social/groups/${g}/messages`, 'POST', { text, ...extra });
const social = () => t.control.store.events.filter((e) => e.event_type === 'social.changed');

describe('social.changed realtime event', () => {
  test('group post emits one refs-only event without message text', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const before = social().length;
    const secretText = 'unique-text-zzz-12345';
    const r = await post(g, secretText);
    expect(r.status).toBe(201);
    const evs = social().slice(before);
    expect(evs.length).toBe(1);
    expect(evs[0]!.correlation).toEqual({ owner_ref: 'alice' });
    expect(evs[0]!.data).toEqual({ topic: 'group', space_ref: sp.ref, group_ref: g });
    expect(JSON.stringify(evs[0])).not.toContain(secretText);
    const feed = await call('/v1/ui/events?cursor=0');
    expect(JSON.stringify(feed.j)).toContain('social.changed');
  });
  test('space patch emits topic space; GET emits nothing', async () => {
    const sp = await t.newSpace('family');
    const before = social().length;
    await call(`/v1/social/spaces/${sp.ref}`);
    expect(social().length).toBe(before);
    await call(`/v1/social/spaces/${sp.ref}`, 'PATCH', { name: 'x' });
    expect(social().slice(before).map((e) => e.data.topic)).toEqual(['space']);
  });
});

describe('auto router', () => {
  test('picks at most 4 by role keywords and records router_pick', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const role = sp.roster[1].charter.role_title as string;
    const r = await post(g, `请 ${role} 看看这件事`, { mode: 'auto' });
    expect(r.status).toBe(201);
    const turns = r.j.messages.filter((m: any) => m.kind === 'turn');
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.length).toBeLessThanOrEqual(4);
    const pick = turns[0].blocks.find((b: any) => b.type === 'router_pick');
    expect(pick.picked_by).toBe('rules');
    expect(pick.bot_refs.length).toBeLessThanOrEqual(4);
    expect(pick.bot_refs).toContain(turns[0].author_ref);
    expect(r.j.orchestration.mode).toBe('auto');
  });
  test('zero pick posts the system message', async () => {
    const sp = await t.newSpace('company');
    const r = await post(sp.groups[0].ref, '好的', { mode: 'auto' });
    expect(r.j.messages.filter((m: any) => m.kind === 'turn').length).toBe(0);
    const sys = r.j.messages.find((m: any) => m.author_kind === 'system');
    expect(sys.text).toBe('没有成员接这条');
    expect(sys.blocks.some((b: any) => b.type === 'router_pick' && b.bot_refs.length === 0)).toBe(true);
  });
  test('explicit @mention overrides the chooser; chooser seam is replaceable and sanitised', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const target = sp.roster[2];
    const r = await post(g, `好的 @${target.ref}`, { mode: 'auto' });
    const turns = r.j.messages.filter((m: any) => m.kind === 'turn');
    expect(turns.map((m: any) => m.author_ref)).toEqual([target.ref]);
    const old = t.hub.svc.chooser;
    t.hub.svc.chooser = () => ({ picked_by: 'model', bot_refs: ['bot_evil', ...sp.roster.map((x: any) => x.ref)], reason: 'm' });
    const r2 = await post(g, '随便说点什么吧大家');
    t.hub.svc.chooser = old;
    const t2 = r2.j.messages.filter((m: any) => m.kind === 'turn');
    expect(t2.length).toBeLessThanOrEqual(4);
    expect(t2.some((m: any) => m.author_ref === 'bot_evil')).toBe(false);
    expect(t2[0].blocks.find((b: any) => b.type === 'router_pick').picked_by).toBe('model');
  });
  test('invalid mode rejected; existing modes unchanged', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    expect((await post(g, 'x', { mode: 'nope' })).status).toBe(400);
    const r = await post(g, 'hello', { mode: 'lead_moderated' });
    expect(r.j.messages.some((m: any) => m.blocks.some((b: any) => b.type === 'router_pick'))).toBe(false);
    expect(r.j.messages.filter((m: any) => m.kind === 'turn').length).toBeGreaterThanOrEqual(2);
  });
});

describe('budget reservation', () => {
  test('endpoint shape and settle after stub turns', async () => {
    const sp = await t.newSpace('company');
    await post(sp.groups[0].ref, 'hello');
    const b = await call(`/v1/social/spaces/${sp.ref}/budget`);
    expect(b.status).toBe(200);
    expect(b.j.day).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(Object.keys(b.j.pool).sort()).toEqual(['reserved_units', 'spent_units', 'total_units']);
    expect(b.j.pool.reserved_units).toBe(0);
    expect(b.j.pool.spent_units).toBeGreaterThan(0);
    expect(Object.keys(b.j.bots[0]).sort()).toEqual(['base_limit_units', 'bot_ref', 'limit_units', 'overtime_units', 'reserved_units', 'spent_units']);
  });
  test('over-limit bot does not answer; budget_blocked system message', async () => {
    const sp = await t.newSpace('company');
    const g = sp.groups[0].ref;
    const target = sp.roster[1];
    const gen = t.hub.svc.genome('alice', target.ref);
    gen.compensation_guard.daily_budget_units = 0;
    gen.compensation_guard.over_budget_policy = 'stop';
    t.hub.svc.repo.put('genome', gen);
    const r = await post(g, `@${target.ref} 你好`, { mode: 'free_mention' });
    expect(r.j.messages.filter((m: any) => m.kind === 'turn').length).toBe(0);
    const sys = r.j.messages.find((m: any) => m.blocks.some((b: any) => b.type === 'budget_blocked'));
    expect(sys.text).toBe(`${gen.name} 今日额度已用完`);
    expect(sys.blocks.find((b: any) => b.type === 'budget_blocked').bot_ref).toBe(target.ref);
  });
  test('reservations count against the limit and release on settle', () => {
    const svc = t.hub.svc;
    return t.newSpace('company').then((sp) => {
      const space = svc.space('alice', sp.ref);
      const bot = svc.genome('alice', sp.roster[0].ref);
      bot.compensation_guard.over_budget_policy = 'stop';
      bot.compensation_guard.daily_budget_units = 10;
      const a = svc.reserveTurn('alice', bot, space);
      expect(a.ok).toBe(true);
      expect(svc.budgetReport('alice', sp.ref).bots.find((x) => x.bot_ref === bot.ref)!.reserved_units).toBe(a.cost);
      const b = svc.reserveTurn('alice', bot, space);
      expect(b.ok).toBe(a.cost * 2 <= 10);
      a.settle(0);
      expect(svc.budgetReport('alice', sp.ref).pool.reserved_units).toBe(b.ok ? b.cost : 0);
    });
  });
});
