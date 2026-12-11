import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { openDualModeAssistantDb } from '../src/db/client.js';
import {
  CommerceEntitlementService,
  LaresV4Store,
  sha256Canonical,
  TIER_QUOTA_MATRIX,
} from '../src/commerce/index.js';

describe('T1: Lares v4 Commerce Entitlement, Quote & Dual-Mode Drizzle Store', () => {
  test('self_hosted_byok vs managed_cloud 4-tier quotas, daily refresh priority, and off-peak 50% discount', () => {
    const store = new LaresV4Store();
    const svc = new CommerceEntitlementService(store);
    svc.now = () => new Date('2026-11-12T08:00:00Z');

    // Default is self_hosted_byok: zero platform surcharge, unknown settled spend is null (never 0)
    const initial = svc.getEntitlement('yeisme');
    expect(initial.billing_mode).toBe('self_hosted_byok');
    expect(initial.credits.settled_spend_usd).toBeNull();
    expect(initial.credits.available_total).toBeNull();
    expect(initial.quotas.hosted_sites).toBeNull();
    expect(initial.quotas.pro_packs).toBe(true);

    const byokQuote = svc.quote('yeisme', { operation: 'video_t2v', resolution: '1080p', duration_s: 15, lane: 'fast' });
    expect(byokQuote.effective_credits).toBe(0);
    expect(byokQuote.tier_allowed).toBe(true);

    // Switch to managed_cloud across all 4 tiers
    for (const tier of ['free', 'plus', 'pro', 'studio'] as const) {
      const ent = svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier });
      expect(ent.quotas.concurrent_runs).toBe(TIER_QUOTA_MATRIX[tier].concurrent_runs);
      expect(ent.quotas.hosted_sites).toBe(TIER_QUOTA_MATRIX[tier].hosted_sites);
      expect(ent.quotas.max_video_resolution).toBe(TIER_QUOTA_MATRIX[tier].max_video_resolution);
    }

    // Free tier blocks 1080p / 15s video, allows 720p 5s with daily_refresh=50
    svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'free' });
    const blocked1080 = svc.quote('yeisme', { operation: 'video_t2v', resolution: '1080p', duration_s: 5 });
    expect(blocked1080.tier_allowed).toBe(false);
    expect(blocked1080.budget_guard_action).toBe('upgrade_or_byok');

    // Off-peak 50% calculation: image_compare_3 high fast=42, off_peak=21
    const fastQuote = svc.quote('yeisme', { operation: 'image_compare_3', quality: 'high', lane: 'fast' });
    const offPeakQuote = svc.quote('yeisme', { operation: 'image_compare_3', quality: 'high', lane: 'off_peak' });
    expect(fastQuote.fast_credits).toBe(42);
    expect(offPeakQuote.off_peak_credits).toBe(21);
    expect(offPeakQuote.effective_credits).toBe(21);

    // Priority deduction: daily_refresh (100) -> monthly_fast (2000) -> topup (500)
    svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'plus', topup_add_credits: 500 });
    // video_i2v 10s 720p fast = (10/5)*36 = 72 >= 50 so requires confirmed: true
    expect(() => svc.charge('yeisme', { operation: 'video_i2v', duration_s: 10, resolution: '720p', lane: 'fast' })).toThrow();
    const c1 = svc.charge('yeisme', { operation: 'video_i2v', duration_s: 10, resolution: '720p', lane: 'fast', confirmed: true });
    expect(c1.quote.deduction_plan).toEqual({ from_daily_refresh: 72, from_monthly_fast: 0, from_topup: 0 });
    expect(c1.entitlement.credits.daily_refresh_balance).toBe(28);
    expect(c1.entitlement.credits.monthly_fast_balance).toBe(2000);

    // Next charge 72 consumes remaining 28 daily_refresh + 44 monthly_fast
    const c2 = svc.charge('yeisme', { operation: 'video_i2v', duration_s: 10, resolution: '720p', lane: 'fast', confirmed: true });
    expect(c2.quote.deduction_plan).toEqual({ from_daily_refresh: 28, from_monthly_fast: 44, from_topup: 0 });
    expect(c2.entitlement.credits.daily_refresh_balance).toBe(0);
    expect(c2.entitlement.credits.monthly_fast_balance).toBe(1956);

    // Next UTC day replenishes daily_refresh_balance automatically
    svc.now = () => new Date('2026-11-13T01:00:00Z');
    const nextDay = svc.getEntitlement('yeisme');
    expect(nextDay.credits.daily_refresh_balance).toBe(100);
    expect(nextDay.credits.monthly_fast_balance).toBe(1956);
  });

  test('unknown ledger balance never returns 0 and requires reconcile', () => {
    const store = new LaresV4Store();
    const svc = new CommerceEntitlementService(store);
    svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'pro', ledger_state: 'unknown' });

    const ent = svc.getEntitlement('yeisme');
    expect(ent.credits.available_total).toBeNull();
    expect(ent.credits.daily_refresh_balance).toBeNull();
    expect(ent.credits.monthly_fast_balance).toBeNull();
    expect(ent.credits.settled_spend_usd).toBeNull();

    const q = svc.quote('yeisme', { operation: 'image_single', quality: 'high' });
    expect(q.available_credits).toBeNull();
    expect(q.budget_guard_action).toBe('reconcile_required');
    expect(() => svc.charge('yeisme', { operation: 'image_single', quality: 'high', confirmed: true })).toThrow(/unknown/);
  });

  test('pack license verification enforces declarative manifest digest and pro_verified entitlement', () => {
    const store = new LaresV4Store();
    const svc = new CommerceEntitlementService(store);
    svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'free' });

    const packBody = {
      pack_id: 'pack_manga_pro_v1',
      name: '漫剧旗舰剧组包',
      license_tier: 'pro_verified',
      roles: ['showrunner', 'writer', 'art_director'],
    };
    const manifest = { ...packBody, manifest_digest: sha256Canonical(packBody) };

    // Blocked on free tier without grant
    expect(() => svc.verifyPackLicense('yeisme', manifest)).toThrow('pro/studio');

    // Allowed once granted or upgraded to pro
    svc.configureEntitlement('yeisme', { tier: 'pro' });
    expect(svc.verifyPackLicense('yeisme', manifest).verified).toBe(true);

    // Executable fields rejected fail-closed
    const poisoned = { ...packBody, script: 'rm -rf /' };
    expect(() => svc.verifyPackLicense('yeisme', { ...poisoned, manifest_digest: sha256Canonical(poisoned) })).toThrow(/Executable field/);
  });

  test('commerce packs gate matches the live crew transport contract and fails closed', () => {
    const store = new LaresV4Store();
    const svc = new CommerceEntitlementService(store);

    expect(svc.verifyCommercePacks('yeisme', { operation: 'drama_crew_batch', lane: 'off_peak', effective_credits: 0 })).toEqual({
      verified: true,
      pack_ids: [],
    });

    svc.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'free' });
    expect(svc.verifyCommercePacks('yeisme', { operation: 'drama_crew_batch', lane: 'off_peak', effective_credits: 80 })).toEqual({
      verified: false,
      pack_ids: [],
      reason: 'Current entitlement does not include verified crew packs.',
    });

    expect(svc.verifyCommercePacks('yeisme', { operation: 'image_single', effective_credits: 4 })).toEqual({
      verified: true,
      pack_ids: [],
    });
    expect(() => svc.verifyCommercePacks('yeisme', { operation: 'image_single', effective_credits: -1 })).toThrow(/non-negative/);
  });

  test('isomorphic PGlite + in-memory persistence roundtrip across media_job, entitlement, and hosted_site', async () => {
    using flag = verticalModuleFlag('1');
    const dataDir = mkdtempSync(join(tmpdir(), 'lares-v4-pglite-'));
    const opened = await openDualModeAssistantDb({ mode: 'pglite', dataDir });
    try {
      const store1 = new LaresV4Store();
      await store1.attach(opened.db);
      const svc1 = new CommerceEntitlementService(store1);
      svc1.configureEntitlement('yeisme', { billing_mode: 'managed_cloud', tier: 'studio', topup_add_credits: 300 });
      store1.put('media_job', {
        ref: 'mjob_1',
        owner_ref: 'yeisme',
        revision: 1,
        kind: 'video_i2v',
        route: 'aigora_gateway',
        status: 'succeeded',
      });
      store1.put('hosted_site', {
        ref: 'site_1',
        owner_ref: 'yeisme',
        revision: 1,
        thread_key: 'bot:bot_1',
        state: 'active',
        title: 'ROI Calculator',
      });
      await store1.settle();

      // A core-only startup restores hosted panes and quotas without loading vertical records.
      const panesOnly = new LaresV4Store();
      await panesOnly.attachPaneDb(opened.db);
      expect(panesOnly.list('hosted_site', 'yeisme')).toHaveLength(1);
      expect(new CommerceEntitlementService(panesOnly).getEntitlement('yeisme').tier).toBe('studio');
      expect(panesOnly.list('media_job', 'yeisme')).toHaveLength(0);
      await Promise.all([panesOnly.ensureMediaJobs(), panesOnly.ensureMediaJobs()]);
      expect(panesOnly.get('media_job', 'mjob_1', 'yeisme')?.status).toBe('succeeded');

      // Reload into a brand-new store instance against the same PGlite db
      const store2 = new LaresV4Store();
      await store2.attach(opened.db);
      const svc2 = new CommerceEntitlementService(store2);
      const ent2 = svc2.getEntitlement('yeisme');
      expect(ent2.tier).toBe('studio');
      expect(ent2.credits.topup_balance).toBe(300);
      expect(store2.get('media_job', 'mjob_1', 'yeisme')?.status).toBe('succeeded');
      expect(store2.list('hosted_site', 'yeisme').length).toBe(1);
    } finally {
      await opened.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
