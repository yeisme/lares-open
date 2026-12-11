import { describe, expect, test } from 'bun:test'
import {
  ActivateLicenseRequestSchema,
  buildLaresImportDeepLink,
  COMMERCIAL_GROWTH_API,
  computeRoiNetMultiple,
  DEFAULT_LICENSE_GRACE_DAYS,
  DLP_AUDIT_SCHEMA,
  DlpAuditReportSchema,
  FOUNDING_MEMBER_SEAT_CAP,
  LICENSE_PAYLOAD_SCHEMA,
  LICENSE_PLAN_CATALOG,
  LICENSE_PLAN_FEATURES,
  LICENSE_STATUS_SCHEMA,
  LicensePayloadSchema,
  LicenseStatusSchema,
  MAX_FREE_PACK_TRIALS,
  PACK_TRIAL_RECEIPT_SCHEMA,
  PackTrialReceiptSchema,
  PolarCheckoutRequestSchema,
  PROCUREMENT_KIT_SCHEMA,
  ProcurementKitSchema,
  REFERRAL_PROFILE_SCHEMA,
  ROI_SAVINGS_LEDGER_SCHEMA,
  RoiSavingsLedgerSchema,
  SHARE_SNAPSHOT_SCHEMA,
  ShareSnapshotCreateRequestSchema,
  ShareSnapshotRecordSchema,
  WHITELABEL_BRAND_SCHEMA,
} from '../commercial-growth'

describe('Wave P0 commercial-growth contracts', () => {
  test('freezes canonical routes, pricing catalog, and plan feature sets', () => {
    expect(COMMERCIAL_GROWTH_API.license).toBe('/v1/commercial/license')
    expect(COMMERCIAL_GROWTH_API.licenseActivate).toBe('/v1/commercial/license/activate')
    expect(COMMERCIAL_GROWTH_API.polarWebhook).toBe('/v1/webhooks/polar')
    expect(COMMERCIAL_GROWTH_API.packTrial('pack_side_hustle_scout')).toBe('/v1/packs/pack_side_hustle_scout/trial')
    expect(COMMERCIAL_GROWTH_API.publicShare('abc-123')).toBe('/s/abc-123')
    expect(COMMERCIAL_GROWTH_API.roiLedger).toBe('/v1/stats/roi-ledger')
    expect(COMMERCIAL_GROWTH_API.procurementKit).toBe('/v1/audit/procurement-kit')
    expect(DEFAULT_LICENSE_GRACE_DAYS).toBe(14)
    expect(FOUNDING_MEMBER_SEAT_CAP).toBe(200)
    expect(MAX_FREE_PACK_TRIALS).toBe(3)
    expect(LICENSE_PLAN_CATALOG).toHaveLength(5)
    expect(LICENSE_PLAN_FEATURES.free).toEqual(['core_local_byok'])
    expect(LICENSE_PLAN_FEATURES.pro_lifetime_founding).toContain('whitelabel_branding')
  })

  test('validates license payload, status, activation, and Polar checkout schemas', () => {
    const payload = LicensePayloadSchema.parse({
      schema: LICENSE_PAYLOAD_SCHEMA,
      license_id: 'lic_founding_0042',
      plan: 'pro_lifetime_founding',
      tier: 'pro',
      holder_email_masked: 'ye***@example.com',
      seat_limit: 1,
      issued_at: '2026-12-09T00:00:00.000Z',
      expires_at: null,
      grace_days: 14,
      features: [...LICENSE_PLAN_FEATURES.pro_lifetime_founding],
      founding_seat: 42,
    })
    expect(payload.founding_seat).toBe(42)

    const status = LicenseStatusSchema.parse({
      schema: LICENSE_STATUS_SCHEMA,
      owner_ref: 'yeisme',
      state: 'active',
      plan: 'pro_lifetime_founding',
      tier: 'pro',
      effective_features: [...LICENSE_PLAN_FEATURES.pro_lifetime_founding],
      license_id: payload.license_id,
      holder_email_masked: payload.holder_email_masked,
      seat_limit: 1,
      issued_at: payload.issued_at,
      expires_at: null,
      grace_days: 14,
      grace_days_remaining: 0,
      offline_verified: true,
      founding_seat: 42,
      founding_seats_remaining: 158,
      polar_configured: true,
      referral: {
        schema: REFERRAL_PROFILE_SCHEMA,
        code: 'LARES-YEISME01',
        share_url: 'https://lares.app/?ref=LARES-YEISME01',
        commission_rate: 0.3,
        referred_count: 2,
        earned_credit_usd: 11.4,
      },
      whitelabel: {
        schema: WHITELABEL_BRAND_SCHEMA,
        enabled: true,
        app_name: 'Yeisme Studio OS',
        tagline: 'Autonomous Digital Workforce',
        accent_label: 'Agency Edition',
        hide_powered_by: true,
      },
      updated_at: '2026-12-09T00:00:00.000Z',
    })
    expect(status.data_preserved_on_expiry).toBe(true)

    expect(() => ActivateLicenseRequestSchema.parse({ license_key: 'short' })).toThrow()
    expect(() => PolarCheckoutRequestSchema.parse({ plan: 'free' })).toThrow()
  })

  test('validates Pack sandbox trial, Outbound DLP report, Share snapshot, ROI ledger, and Procurement kit', () => {
    const trial = PackTrialReceiptSchema.parse({
      schema: PACK_TRIAL_RECEIPT_SCHEMA,
      trial_ref: 'trial_001',
      pack_id: 'pack_side_hustle_scout',
      pack_name: 'AI 副业与开源掘金调研团',
      trial_runs_used: 1,
      trial_runs_limit: 3,
      unlimited: false,
      dry_run: true,
      estimated_weekly_hours_saved: 6.5,
      sample_deliverable_markdown: '# Sample Opportunity Matrix\n\n- #1 ai-goofish-monitor',
      sample_metrics: [{ label: 'Sources', value: '8 repos' }],
      created_at: '2026-12-09T00:00:00.000Z',
    })
    expect(trial.dry_run).toBe(true)

    const dlp = DlpAuditReportSchema.parse({
      schema: DLP_AUDIT_SCHEMA,
      passed: true,
      redaction_count: 3,
      categories: { secret: 1, email: 1, phone: 0, private_ip: 0, host_path: 1, custom_term: 0 },
    })
    expect(dlp.redaction_count).toBe(3)

    const createReq = ShareSnapshotCreateRequestSchema.parse({
      kind: 'opportunity_matrix',
      source_ref: 'mtx_01',
      include_clone_pack_id: 'pack_side_hustle_scout',
    })
    expect(createReq.publish_public_route).toBe(true)

    const snap = ShareSnapshotRecordSchema.parse({
      schema: SHARE_SNAPSHOT_SCHEMA,
      share_ref: 'share_01',
      owner_ref: 'yeisme',
      slug: 'mtx-demo-01',
      kind: 'opportunity_matrix',
      source_ref: 'mtx_01',
      title: '8 GitHub Repos Solo Opportunity Matrix',
      publish_public_route: true,
      public_url: '/s/mtx-demo-01',
      deep_link_url: buildLaresImportDeepLink({
        packId: 'pack_side_hustle_scout',
        ref: 'LARES-YEISME01',
        shareSlug: 'mtx-demo-01',
      }),
      standalone_html: '<!doctype html><html><body>demo</body></html>',
      dlp_report: dlp,
      powered_by_visible: true,
      brand_name: 'Lares',
      created_at: '2026-12-09T00:00:00.000Z',
    })
    expect(snap.deep_link_url).toBe(
      'lares://import?pack=pack_side_hustle_scout&ref=LARES-YEISME01&share=mtx-demo-01',
    )

    const roi = RoiSavingsLedgerSchema.parse({
      schema: ROI_SAVINGS_LEDGER_SCHEMA,
      owner_ref: 'yeisme',
      window_days: 30,
      assumptions: { llm_poll_usd: 0.015, gd1_vs_cot_usd: 0.008, hourly_rate_usd: 60 },
      zero_llm_skipped_checks: 524,
      zero_llm_saved_usd: 7.86,
      gd1_zero_output_calls: 120,
      gd1_saved_usd: 0.96,
      completed_goals_count: 6,
      active_watchers_count: 3,
      estimated_hours_saved: 12.5,
      estimated_labor_value_usd: 750,
      actual_llm_spend_usd: 4.2,
      total_saved_usd: 758.82,
      net_roi_multiple: computeRoiNetMultiple(758.82, 4.2),
      daily_series: [{ day: '2026-12-08', zero_llm_skipped_checks: 48, saved_usd: 0.72, actual_spend_usd: 0.14 }],
      weekly_highlights: ['524 zero-LLM watchdog checks skipped with 0 tokens'],
      generated_at: '2026-12-09T00:00:00.000Z',
    })
    expect(roi.net_roi_multiple).toBe(180.7)

    const kit = ProcurementKitSchema.parse({
      schema: PROCUREMENT_KIT_SCHEMA,
      owner_ref: 'yeisme',
      generated_at: '2026-12-09T00:00:00.000Z',
      deployment_mode: 'local_pglite',
      version: '0.1.0',
      audit_chain_valid: true,
      audit_entries_count: 42,
      dlp_enforced: true,
      ssrf_pinned: true,
      zero_port_nodes_count: 2,
      security_controls: [
        {
          control_id: 'ssrf_dns_pinning',
          title: 'SSRF DNS 固定与私有地址阻断',
          title_en: 'SSRF DNS-Pinning & Private Network Block',
          status: 'enforced',
          evidence: 'egress.ts DNS pinning active',
        },
      ],
      redacted_markdown: '# Lares Security & Procurement Kit',
    })
    expect(kit.audit_chain_valid).toBe(true)
  })

  test('sanitizes deep-link helper inputs and bounds ROI multiple calculation', () => {
    expect(buildLaresImportDeepLink({ packId: '../etc/passwd', ref: 'bad ref!' })).toBe('lares://import')
    expect(computeRoiNetMultiple(100, 0)).toBe(100)
    expect(computeRoiNetMultiple(-5, 10)).toBe(0)
  })
})
