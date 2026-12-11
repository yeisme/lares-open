// @ts-nocheck -- imports client TS sources (bundler resolution); executed by bun test only.
import { afterAll, describe, expect, test } from 'bun:test';
import { HttpSocialWorkosTransport } from '@pa/api-client';
import { boot } from './harness.js';

const t = boot('yeisme');
afterAll(() => t.stop());
const api = new HttpSocialWorkosTransport(`http://localhost:${t.server.port}`);
let seq = 0;
const key = () => `v3compat_${++seq}_${Math.random().toString(36).slice(2, 8)}`;

describe('client V3 transport vs control plane: memory, verifier, watchers, copilot & guest passes', () => {
  test('round-trips temporal facts, conflict resolution, ContextPack, verifier, watchers, copilot & guest passes', async () => {
    const sp = await api.createSpace({ archetype: 'company', name: '跨端V3联调', idempotencyKey: key() });
    const grpRef = sp.group_refs[0]!;
    const botA = sp.roster[0]!.bot_ref;
    const botV = sp.roster[1]!.bot_ref;

    // 1. Temporal facts & conflict resolution + ContextPack
    const f1 = await api.admitTemporalFact({ spaceRef: sp.space_ref, topic: 'sla', text: 'P99 < 400ms', idempotencyKey: key() });
    expect(f1.fact.status).toBe('active');
    const f2 = await api.admitTemporalFact({ spaceRef: sp.space_ref, topic: 'sla', text: 'P99 < 250ms', mode: 'contest', idempotencyKey: key() });
    expect(f2.fact.status).toBe('contested');
    expect(f2.contested.length).toBe(2);

    const resolved = await api.resolveTemporalFact({ spaceRef: sp.space_ref, factRef: f2.fact.fact_ref, decision: 'keep', idempotencyKey: key() });
    expect(resolved.resolved.status).toBe('active');
    expect(resolved.contested.length).toBe(0);

    const pack = await api.getContextPack(sp.space_ref);
    expect(pack.byte_length).toBeLessThanOrEqual(2048);
    expect(pack.serialized_prompt).toContain('P99 < 250ms');
    expect(pack.serialized_prompt).not.toContain('P99 < 400ms');

    // 2. Independent Mission Verification
    const m = await api.createMission({ title: '跨端质检交付', idempotencyKey: key() });
    const stamped = await api.verifyMission({
      missionId: m.mission_id,
      authorRef: botA,
      reviewerRef: botV,
      checks: { citation: true, budget: true, consistency: true, taste: true },
      idempotencyKey: key(),
    });
    expect(stamped.verification.verdict).toBe('verified');
    const vList = await api.listVerifications();
    expect(vList.some((x) => x.receipt_ref === stamped.verification.receipt_ref)).toBe(true);

    // 3. Watchers & Browser Copilot takeover/resume
    await t.call('/v1/social/watchers', 'POST', {
      space_ref: sp.space_ref,
      source: 'hotlist',
      idempotency_key: key(),
      summary: '榜单异动草稿',
    });
    const watchers = await api.listWatchers(sp.space_ref);
    expect(watchers.length).toBeGreaterThanOrEqual(1);

    const tkoRaw = await t.call('/v1/social/browser/takeover', 'POST', {
      space_ref: sp.space_ref,
      reason: 'captcha',
      url: 'https://portal.example.com',
    });
    const copilotBefore = await api.listBrowserCopilot(sp.space_ref);
    expect(copilotBefore.takeovers.some((x) => x.status === 'pending')).toBe(true);

    const resumed = await api.resumeBrowserTakeover({ takeoverRef: tkoRaw.j.takeover_ref, idempotencyKey: key() });
    expect(resumed.status).toBe('resumed');

    // 4. Guest Passes issue + list (token scrubbed) + revoke
    const gp = await api.issueGuestPass({
      spaceRef: sp.space_ref,
      groupRef: grpRef,
      guestLabel: 'ext-audit-bot',
      maxTurns: 2,
      idempotencyKey: key(),
    });
    expect(gp.pass_token).toMatch(/^gp_/);
    const passes = await api.listGuestPasses(sp.space_ref);
    expect(JSON.stringify(passes)).not.toContain(gp.pass_token);

    const revoked = await api.revokeGuestPass({ passRef: gp.pass.pass_ref, idempotencyKey: key() });
    expect(revoked.status).toBe('revoked');
  });
});
