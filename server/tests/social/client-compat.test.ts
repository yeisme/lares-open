// @ts-nocheck -- imports client TS sources (bundler resolution); executed by bun test only.
/**
 * Wire-compat: drives the REAL client transport (HttpSocialWorkosTransport + @pa/contracts fail-closed
 * parsers from client/personal-assistant) against the in-process control plane routes.
 * Fails when any field/shape drifts between client contracts and backend.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { HttpSocialWorkosTransport } from '@pa/api-client';
import { boot } from './harness.js';

const t = boot('yeisme');
afterAll(() => t.stop());
const api = new HttpSocialWorkosTransport(`http://localhost:${t.server.port}`);
let n = 0;
const k = () => `compat_${++n}_${Math.random().toString(36).slice(2, 8)}`;

describe('client transport vs control plane: spaces/stage/genome', () => {
  test('capability is advertised as raw features.social_workos_v2', async () => {
    const caps = await t.call('/v1/capabilities');
    expect(caps.j.features.social_workos_v2).toBe(true);
    expect(await api.hasCapability()).toBe(true);
  });

  test('space, stage, genome parse without defaults', async () => {
    const sp = await api.createSpace({ archetype: 'company', name: '研发公司', idempotencyKey: k() });
    expect(sp.name).toBe('研发公司');
    expect(sp.roster.length).toBeGreaterThanOrEqual(5);
    expect(sp.group_refs.length).toBeGreaterThanOrEqual(3);
    expect(sp.budget_pool.total_units).toBeGreaterThan(0);
    expect(sp.panels.sop.length).toBeGreaterThan(0);
    expect((await api.listSpaces()).some((s) => s.space_ref === sp.space_ref)).toBe(true);
    const stage = await api.getStage(sp.space_ref);
    expect(stage.actors.length).toBe(sp.roster.length);
    expect(stage.actors.every((a) => a.zone !== 'reconcile_bay')).toBe(true);
    const g = await api.getGenome(sp.roster[0]!.bot_ref);
    expect(g.genome.bot_ref).toBe(sp.roster[0]!.bot_ref);
    expect(g.genome.charter.role_title).toBe(sp.roster[0]!.role_title);
    expect(g.etag).not.toBe('');
    const patched = await api.patchGenome({ botRef: g.genome.bot_ref, ifMatch: g.etag, patch: { soul: { motto: '先对齐目标' } } });
    expect(patched.genome.soul.motto).toBe('先对齐目标');
  });

  test('town bounty board: bid then pick creates a crew group', async () => {
    const town = await api.createSpace({ archetype: 'town', idempotencyKey: k() });
    const bounty = town.panels.bounty_board[0]!;
    expect(bounty.status).toBe('open');
    const withBid = await api.submitBid({ spaceRef: town.space_ref, bountyId: bounty.bounty_id, workshop_ref: town.roster[0]!.bot_ref, pitch: '三天出概念稿', estimated_units: 40, idempotencyKey: k() });
    const bid = withBid.panels.bounty_board[0]!.bids[0]!;
    expect(bid.pitch).toBe('三天出概念稿');
    const picked = await api.pickBountyWinner({ spaceRef: town.space_ref, bountyId: bounty.bounty_id, bidId: bid.bid_id, idempotencyKey: k() });
    expect(picked.group_ref).toMatch(/^grp_/);
    expect(picked.space.panels.bounty_board[0]!.status).toBe('picked');
    expect(picked.space.group_refs).toContain(picked.group_ref);
    await expect(api.submitBid({ spaceRef: town.space_ref, bountyId: bounty.bounty_id, workshop_ref: 'x', pitch: 'late', estimated_units: null, idempotencyKey: k() })).rejects.toThrow();
  });
});
