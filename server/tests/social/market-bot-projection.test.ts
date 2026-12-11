import { afterEach, describe, expect, test } from 'bun:test';
import { boot } from './harness.js';

let h: ReturnType<typeof boot>;
afterEach(() => h?.stop());

describe('market install → Bots', () => {
  test('installed blueprint shows up in the snapshot bots and accepts messages', async () => {
    h = boot();
    const sp = await h.newSpace('company');
    const before = await h.call('/v1/ui/snapshot');
    const res = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_market_intel', space_ref: sp.ref }, { 'idempotency-key': 'mi-1' });
    expect(res.status).toBe(201);
    const ref = res.j.installed_bot_refs[0] as string;
    const snap = await h.call('/v1/ui/snapshot');
    const bot = snap.j.bots.find((b: any) => b.bot_ref === ref);
    expect(bot).toBeTruthy();
    expect(bot.display_name).toBe('情报分析师');
    expect(bot.job).toBe('research');
    expect(bot.canonical_chat_ref).toBe(`chat_${ref}`);
    expect(bot.editable).toBe(true);
    expect(snap.j.bots.length).toBeGreaterThan(before.j.bots.length);
    const msg = await h.call(`/v1/bot-chats/${ref}/messages`, 'POST', { body: '你好' }, { 'idempotency-key': 'mi-msg-1' });
    expect(msg.status).toBeLessThan(300);
    // Replay does not duplicate the bot.
    const again = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_market_intel', space_ref: sp.ref }, { 'idempotency-key': 'mi-1' });
    expect(again.j.replayed).toBe(true);
    const snap2 = await h.call('/v1/ui/snapshot');
    expect(snap2.j.bots.filter((b: any) => b.bot_ref === ref).length).toBe(1);
  });

  test('space roster genomes are projected as bots; renaming syncs the genome', async () => {
    h = boot();
    const sp = await h.newSpace('family');
    const g = sp.roster[0];
    const snap = await h.call('/v1/ui/snapshot');
    expect(snap.j.bots.some((b: any) => b.bot_ref === g.ref)).toBe(true);
    const r = await h.call(`/v1/bots/${g.ref}`, 'PATCH', { display_name: '阿管' });
    expect(r.status).toBe(200);
    expect(h.hub.svc.genome('alice', g.ref).name).toBe('阿管');
  });

  test('target_group_ref puts the new bot into that group only', async () => {
    h = boot();
    const sp = await h.newSpace('company');
    const target = sp.groups[1];
    const res = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_harsh_reviewer', space_ref: sp.ref, target_group_ref: target.ref }, { 'idempotency-key': 'tg-1' });
    expect(res.status).toBe(201);
    expect(res.j.target_group_ref).toBe(target.ref);
    const ref = res.j.installed_bot_refs[0];
    const groups = h.hub.svc.groups('alice', sp.ref);
    expect(groups.find((x) => x.ref === target.ref)!.member_bot_refs).toContain(ref);
    expect(groups.find((x) => x.ref === sp.groups[0].ref)!.member_bot_refs).not.toContain(ref);
    // Group alone is enough to locate the space.
    const viaGroup = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_qa_auditor', target_group_ref: target.ref }, { 'idempotency-key': 'tg-2' });
    expect(viaGroup.status).toBe(201);
    expect(viaGroup.j.space_ref).toBe(sp.ref);
    const missing = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_qa_auditor', target_group_ref: 'grp_nope' }, { 'idempotency-key': 'tg-3' });
    expect(missing.status).toBe(404);
  });

  test('daily budget is an integer 1..1000; default follows the blueprint tier', async () => {
    h = boot();
    const sp = await h.newSpace('company');
    for (const [i, bad] of [0, -1, 1001, 2.5, '40'].entries()) {
      const r = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_qa_auditor', space_ref: sp.ref, daily_budget_units: bad }, { 'idempotency-key': `b-bad-${i}` });
      expect(r.status).toBe(400);
    }
    const ok = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_qa_auditor', space_ref: sp.ref, daily_budget_units: 1000 }, { 'idempotency-key': 'b-ok' });
    expect(h.hub.svc.genome('alice', ok.j.installed_bot_refs[0]).compensation_guard.daily_budget_units).toBe(1000);
    const dflt = await h.call('/v1/market/install', 'POST', { blueprint_id: 'bp_fullstack_architect', space_ref: sp.ref }, { 'idempotency-key': 'b-def' });
    expect(h.hub.svc.genome('alice', dflt.j.installed_bot_refs[0]).compensation_guard.daily_budget_units).toBe(60);
  });

  test('tryout answers the prompt with zero writes and rejects secrets', async () => {
    h = boot();
    const r = await h.call('/v1/market/tryout', 'POST', { blueprint_id: 'bp_growth_hacker', prompt: '下周怎么拉新？' });
    expect(r.status).toBe(200);
    expect(r.j.writes).toBe(0);
    expect(r.j.interview[0].role).toBe('candidate');
    expect(r.j.interview[0].text).toContain('下周怎么拉新');
    expect(r.j.offer_defaults).toEqual({ daily_budget_units: 20, autonomy_ceiling: 1 });
    expect(h.hub.svc.listSpaces('alice').length).toBe(0);
    const s = await h.call('/v1/market/tryout', 'POST', { blueprint_id: 'bp_growth_hacker', prompt: 'my key sk-abcdefghijklmnopqrstuvwxyz123456' });
    expect(s.status).toBe(400);
  });
});
