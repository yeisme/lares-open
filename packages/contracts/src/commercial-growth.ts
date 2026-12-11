import { z } from 'zod'

// ---------------------------------------------------------------- Schema & Route Constants

export const LICENSE_PAYLOAD_SCHEMA = 'lares.license.v1' as const
export const LICENSE_STATUS_SCHEMA = 'lares.license_status.v1' as const
export const POLAR_CHECKOUT_SCHEMA = 'lares.polar_checkout_intent.v1' as const
export const REFERRAL_PROFILE_SCHEMA = 'lares.referral_profile.v1' as const
export const WHITELABEL_BRAND_SCHEMA = 'lares.whitelabel_brand.v1' as const
export const PACK_TRIAL_RECEIPT_SCHEMA = 'lares.pack_trial_receipt.v1' as const
export const DLP_AUDIT_SCHEMA = 'lares.dlp_audit.v1' as const
export const SHARE_SNAPSHOT_SCHEMA = 'lares.share_snapshot.v1' as const
export const ROI_SAVINGS_LEDGER_SCHEMA = 'lares.roi_savings_ledger.v1' as const
export const PROCUREMENT_KIT_SCHEMA = 'lares.procurement_kit.v1' as const

export const DEFAULT_LICENSE_GRACE_DAYS = 14 as const
export const FOUNDING_MEMBER_SEAT_CAP = 200 as const
export const MAX_FREE_PACK_TRIALS = 3 as const
export const REFERRAL_COMMISSION_RATE = 0.3 as const

export const COMMERCIAL_GROWTH_API = {
  license: '/v1/commercial/license',
  licenseActivate: '/v1/commercial/license/activate',
  checkout: '/v1/commercial/checkout',
  polarWebhook: '/v1/webhooks/polar',
  whitelabel: '/v1/commercial/whitelabel',
  packTrial: (packId: string) => `/v1/packs/${encodeURIComponent(packId)}/trial`,
  shares: '/v1/shares',
  shareDetail: (shareRef: string) => `/v1/shares/${encodeURIComponent(shareRef)}`,
  publicShare: (slug: string) => `/s/${encodeURIComponent(slug)}`,
  roiLedger: '/v1/stats/roi-ledger',
  procurementKit: '/v1/audit/procurement-kit',
} as const

// ---------------------------------------------------------------- License, Polar.sh MoR, Referral & White-Label

export const LICENSE_PLANS = [
  'free',
  'pro_monthly',
  'pro_lifetime_founding',
  'studio_team',
  'whitelabel_agency',
] as const
export const LicensePlanSchema = z.enum(LICENSE_PLANS)
export type LicensePlan = z.infer<typeof LicensePlanSchema>

export const LICENSE_STATES = [
  'active',
  'grace_offline',
  'expired',
  'revoked',
  'invalid',
  'unconfigured',
] as const
export const LicenseStateSchema = z.enum(LICENSE_STATES)
export type LicenseState = z.infer<typeof LicenseStateSchema>

export const LICENSE_FEATURES = [
  'core_local_byok',
  'pro_packs_unlimited',
  'multi_machine_fleet_extended',
  'clean_brand_shares',
  'whitelabel_branding',
  'team_shared_approvals',
  'priority_cloud_credits',
] as const
export const LicenseFeatureSchema = z.enum(LICENSE_FEATURES)
export type LicenseFeature = z.infer<typeof LicenseFeatureSchema>

export const LICENSE_PLAN_TIER: Record<LicensePlan, 'free' | 'plus' | 'pro' | 'studio'> = {
  free: 'free',
  pro_monthly: 'pro',
  pro_lifetime_founding: 'pro',
  studio_team: 'studio',
  whitelabel_agency: 'studio',
}

export const LICENSE_PLAN_FEATURES: Record<LicensePlan, readonly LicenseFeature[]> = {
  free: ['core_local_byok'],
  pro_monthly: ['core_local_byok', 'pro_packs_unlimited', 'multi_machine_fleet_extended', 'clean_brand_shares'],
  pro_lifetime_founding: [
    'core_local_byok',
    'pro_packs_unlimited',
    'multi_machine_fleet_extended',
    'clean_brand_shares',
    'whitelabel_branding',
  ],
  studio_team: [
    'core_local_byok',
    'pro_packs_unlimited',
    'multi_machine_fleet_extended',
    'clean_brand_shares',
    'team_shared_approvals',
    'priority_cloud_credits',
  ],
  whitelabel_agency: [
    'core_local_byok',
    'pro_packs_unlimited',
    'multi_machine_fleet_extended',
    'clean_brand_shares',
    'whitelabel_branding',
    'team_shared_approvals',
    'priority_cloud_credits',
  ],
}

export interface LicensePlanCatalogItem {
  plan: LicensePlan
  price_usd: number
  billing_cycle: 'free' | 'monthly' | 'lifetime' | 'annual'
  seat_limit: number
  badge_zh: string
  badge_en: string
  name_zh: string
  name_en: string
}

export const LICENSE_PLAN_CATALOG: readonly LicensePlanCatalogItem[] = [
  {
    plan: 'free',
    price_usd: 0,
    billing_cycle: 'free',
    seat_limit: 1,
    badge_zh: '开源自托管',
    badge_en: 'Open Core',
    name_zh: '社区免费版 (BYOK)',
    name_en: 'Community Free (BYOK)',
  },
  {
    plan: 'pro_monthly',
    price_usd: 19,
    billing_cycle: 'monthly',
    seat_limit: 1,
    badge_zh: '独立开发者首选',
    badge_en: 'Solo Builder',
    name_zh: 'Pro 个人商业授权',
    name_en: 'Pro Solo License',
  },
  {
    plan: 'pro_lifetime_founding',
    price_usd: 149,
    billing_cycle: 'lifetime',
    seat_limit: 1,
    badge_zh: '限量 200 席创始买断',
    badge_en: 'Founding 200 Lifetime',
    name_zh: 'Founding Member 终身版',
    name_en: 'Founding Member Lifetime',
  },
  {
    plan: 'studio_team',
    price_usd: 49,
    billing_cycle: 'monthly',
    seat_limit: 5,
    badge_zh: '小团队 5 席',
    badge_en: '5 Seats',
    name_zh: 'Studio 协同版',
    name_en: 'Studio Team',
  },
  {
    plan: 'whitelabel_agency',
    price_usd: 999,
    billing_cycle: 'lifetime',
    seat_limit: 20,
    badge_zh: '机构白标交付',
    badge_en: 'Agency White-Label',
    name_zh: 'White-Label 白标套件',
    name_en: 'Agency White-Label Kit',
  },
]

export const LicensePayloadSchema = z.object({
  schema: z.literal(LICENSE_PAYLOAD_SCHEMA),
  license_id: z.string().min(4).max(128),
  plan: LicensePlanSchema,
  tier: z.enum(['free', 'plus', 'pro', 'studio']),
  holder_email_masked: z.string().min(3).max(160),
  seat_limit: z.number().int().min(1).max(500).default(1),
  issued_at: z.string().min(1),
  expires_at: z.string().nullable(),
  grace_days: z.number().int().min(0).max(90).default(DEFAULT_LICENSE_GRACE_DAYS),
  features: z.array(LicenseFeatureSchema).min(1),
  founding_seat: z.number().int().min(1).max(FOUNDING_MEMBER_SEAT_CAP).optional(),
  polar_order_id: z.string().min(1).max(128).optional(),
})
export type LicensePayload = z.infer<typeof LicensePayloadSchema>

export const ReferralProfileSchema = z.object({
  schema: z.literal(REFERRAL_PROFILE_SCHEMA),
  code: z.string().min(4).max(40),
  share_url: z.string().min(1),
  commission_rate: z.number().min(0).max(0.8).default(REFERRAL_COMMISSION_RATE),
  referred_count: z.number().int().nonnegative().default(0),
  earned_credit_usd: z.number().nonnegative().default(0),
})
export type ReferralProfile = z.infer<typeof ReferralProfileSchema>

export const WhiteLabelBrandSchema = z.object({
  schema: z.literal(WHITELABEL_BRAND_SCHEMA),
  enabled: z.boolean().default(false),
  app_name: z.string().min(1).max(60).default('Lares'),
  tagline: z.string().max(140).default('Local-First Personal AI OS'),
  accent_label: z.string().max(40).default('One-Person Company'),
  hide_powered_by: z.boolean().default(false),
  updated_at: z.string().optional(),
})
export type WhiteLabelBrand = z.infer<typeof WhiteLabelBrandSchema>

export const WhiteLabelBrandUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  app_name: z.string().trim().min(1).max(60).optional(),
  tagline: z.string().trim().max(140).optional(),
  accent_label: z.string().trim().max(40).optional(),
  hide_powered_by: z.boolean().optional(),
})
export type WhiteLabelBrandUpdate = z.infer<typeof WhiteLabelBrandUpdateSchema>

export const LicenseStatusSchema = z.object({
  schema: z.literal(LICENSE_STATUS_SCHEMA),
  owner_ref: z.string().min(1),
  state: LicenseStateSchema,
  plan: LicensePlanSchema,
  tier: z.enum(['free', 'plus', 'pro', 'studio']),
  billing_mode: z.enum(['self_hosted_byok', 'managed_cloud']).default('self_hosted_byok'),
  effective_features: z.array(LicenseFeatureSchema),
  license_id: z.string().nullable().optional(),
  holder_email_masked: z.string().nullable().optional(),
  seat_limit: z.number().int().min(1).default(1),
  issued_at: z.string().nullable().optional(),
  expires_at: z.string().nullable().optional(),
  grace_days: z.number().int().nonnegative().default(DEFAULT_LICENSE_GRACE_DAYS),
  grace_days_remaining: z.number().int().nonnegative().default(0),
  offline_verified: z.boolean().default(false),
  data_preserved_on_expiry: z.literal(true).default(true),
  founding_seat: z.number().int().min(1).max(FOUNDING_MEMBER_SEAT_CAP).nullable().optional(),
  founding_seats_remaining: z.number().int().min(0).max(FOUNDING_MEMBER_SEAT_CAP).default(FOUNDING_MEMBER_SEAT_CAP),
  polar_configured: z.boolean().default(false),
  referral: ReferralProfileSchema,
  whitelabel: WhiteLabelBrandSchema,
  updated_at: z.string().min(1),
})
export type LicenseStatus = z.infer<typeof LicenseStatusSchema>

export const ActivateLicenseRequestSchema = z.object({
  license_key: z.string().trim().min(20).max(4096),
})
export type ActivateLicenseRequest = z.infer<typeof ActivateLicenseRequestSchema>

export const PolarCheckoutRequestSchema = z.object({
  plan: z.enum(['pro_monthly', 'pro_lifetime_founding', 'studio_team', 'whitelabel_agency']),
  referral_code: z.string().trim().min(4).max(40).optional(),
  customer_email: z.string().email().optional(),
  success_url: z.string().url().optional(),
})
export type PolarCheckoutRequest = z.infer<typeof PolarCheckoutRequestSchema>

export const PolarCheckoutResponseSchema = z.object({
  schema: z.literal(POLAR_CHECKOUT_SCHEMA),
  plan: LicensePlanSchema,
  provider: z.literal('polar_mor'),
  checkout_url: z.string().url(),
  price_usd: z.number().nonnegative(),
  currency: z.literal('USD'),
  referral_code_applied: z.string().nullable().optional(),
  expires_at: z.string().min(1),
})
export type PolarCheckoutResponse = z.infer<typeof PolarCheckoutResponseSchema>

// ---------------------------------------------------------------- Pack Sandbox Try-Before-Buy

export const PackTrialRequestSchema = z.object({
  sample_input: z.string().trim().max(1200).optional(),
  locale: z.enum(['zh-CN', 'en']).optional(),
})
export type PackTrialRequest = z.infer<typeof PackTrialRequestSchema>

export const PackTrialMetricSchema = z.object({
  label: z.string().min(1).max(80),
  value: z.string().min(1).max(80),
})

export const PackTrialReceiptSchema = z.object({
  schema: z.literal(PACK_TRIAL_RECEIPT_SCHEMA),
  trial_ref: z.string().min(1),
  pack_id: z.string().min(1),
  pack_name: z.string().min(1),
  trial_runs_used: z.number().int().min(1),
  trial_runs_limit: z.number().int().min(1).default(MAX_FREE_PACK_TRIALS),
  unlimited: z.boolean().default(false),
  dry_run: z.literal(true),
  estimated_weekly_hours_saved: z.number().nonnegative(),
  sample_deliverable_markdown: z.string().min(1),
  sample_metrics: z.array(PackTrialMetricSchema).max(6).default([]),
  created_at: z.string().min(1),
})
export type PackTrialReceipt = z.infer<typeof PackTrialReceiptSchema>

export const PackTrialStatusSchema = z.object({
  pack_id: z.string().min(1),
  trial_runs_used: z.number().int().nonnegative(),
  trial_runs_limit: z.number().int().min(1).default(MAX_FREE_PACK_TRIALS),
  unlimited: z.boolean().default(false),
  last_receipt: PackTrialReceiptSchema.nullable().optional(),
})
export type PackTrialStatus = z.infer<typeof PackTrialStatusSchema>

// ---------------------------------------------------------------- Outbound DLP & Dual-Mode Share Snapshots

export const DLP_CATEGORIES = ['secret', 'email', 'phone', 'private_ip', 'host_path', 'custom_term'] as const
export type DlpCategory = (typeof DLP_CATEGORIES)[number]

export const DlpCategoryCountsSchema = z.object({
  secret: z.number().int().nonnegative().default(0),
  email: z.number().int().nonnegative().default(0),
  phone: z.number().int().nonnegative().default(0),
  private_ip: z.number().int().nonnegative().default(0),
  host_path: z.number().int().nonnegative().default(0),
  custom_term: z.number().int().nonnegative().default(0),
})
export type DlpCategoryCounts = z.infer<typeof DlpCategoryCountsSchema>

export const DlpAuditReportSchema = z.object({
  schema: z.literal(DLP_AUDIT_SCHEMA),
  passed: z.boolean(),
  redaction_count: z.number().int().nonnegative(),
  categories: DlpCategoryCountsSchema,
  blocked_reason: z.string().optional(),
})
export type DlpAuditReport = z.infer<typeof DlpAuditReportSchema>

export const SHARE_SNAPSHOT_KINDS = ['opportunity_matrix', 'swarm_replay', 'roi_weekly_poster'] as const
export const ShareSnapshotKindSchema = z.enum(SHARE_SNAPSHOT_KINDS)
export type ShareSnapshotKind = z.infer<typeof ShareSnapshotKindSchema>

export const ShareSnapshotCreateRequestSchema = z.object({
  kind: ShareSnapshotKindSchema,
  source_ref: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(140).optional(),
  include_clone_pack_id: z.string().trim().min(1).max(80).optional(),
  publish_public_route: z.boolean().default(true),
  custom_redact_terms: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  expires_in_days: z.number().int().min(1).max(365).optional(),
  locale: z.enum(['zh-CN', 'en']).optional(),
})
export type ShareSnapshotCreateRequest = z.infer<typeof ShareSnapshotCreateRequestSchema>

export const ShareSnapshotSummarySchema = z.object({
  schema: z.literal(SHARE_SNAPSHOT_SCHEMA),
  share_ref: z.string().min(1),
  owner_ref: z.string().min(1),
  slug: z.string().min(4).max(80),
  kind: ShareSnapshotKindSchema,
  source_ref: z.string().min(1),
  title: z.string().min(1),
  publish_public_route: z.boolean(),
  public_url: z.string().nullable().optional(),
  deep_link_url: z.string().min(1),
  dlp_report: DlpAuditReportSchema,
  powered_by_visible: z.boolean(),
  brand_name: z.string().min(1).default('Lares'),
  created_at: z.string().min(1),
  expires_at: z.string().nullable().optional(),
  revoked_at: z.string().nullable().optional(),
})
export type ShareSnapshotSummary = z.infer<typeof ShareSnapshotSummarySchema>

export const ShareSnapshotRecordSchema = ShareSnapshotSummarySchema.extend({
  standalone_html: z.string().min(1),
})
export type ShareSnapshotRecord = z.infer<typeof ShareSnapshotRecordSchema>

export const ShareSnapshotListResponseSchema = z.object({
  items: z.array(ShareSnapshotSummarySchema),
  total: z.number().int().nonnegative(),
})
export type ShareSnapshotListResponse = z.infer<typeof ShareSnapshotListResponseSchema>

// ---------------------------------------------------------------- ROI & Zero-LLM Savings Ledger

export const RoiAssumptionsSchema = z.object({
  llm_poll_usd: z.number().positive().default(0.015),
  gd1_vs_cot_usd: z.number().positive().default(0.008),
  hourly_rate_usd: z.number().positive().default(60),
})
export type RoiAssumptions = z.infer<typeof RoiAssumptionsSchema>

export const RoiDailyPointSchema = z.object({
  day: z.string().min(8).max(16),
  zero_llm_skipped_checks: z.number().int().nonnegative(),
  saved_usd: z.number().nonnegative(),
  actual_spend_usd: z.number().nonnegative(),
})
export type RoiDailyPoint = z.infer<typeof RoiDailyPointSchema>

export const RoiSavingsLedgerSchema = z.object({
  schema: z.literal(ROI_SAVINGS_LEDGER_SCHEMA),
  owner_ref: z.string().min(1),
  window_days: z.number().int().min(1).max(365),
  assumptions: RoiAssumptionsSchema,
  zero_llm_skipped_checks: z.number().int().nonnegative(),
  zero_llm_saved_usd: z.number().nonnegative(),
  gd1_zero_output_calls: z.number().int().nonnegative(),
  gd1_saved_usd: z.number().nonnegative(),
  completed_goals_count: z.number().int().nonnegative(),
  active_watchers_count: z.number().int().nonnegative(),
  estimated_hours_saved: z.number().nonnegative(),
  estimated_labor_value_usd: z.number().nonnegative(),
  actual_llm_spend_usd: z.number().nonnegative(),
  total_saved_usd: z.number().nonnegative(),
  net_roi_multiple: z.number().nonnegative(),
  daily_series: z.array(RoiDailyPointSchema),
  weekly_highlights: z.array(z.string().min(1)).max(8),
  generated_at: z.string().min(1),
})
export type RoiSavingsLedger = z.infer<typeof RoiSavingsLedgerSchema>

// ---------------------------------------------------------------- Enterprise Security & Procurement Kit

export const ProcurementSecurityControlSchema = z.object({
  control_id: z.string().min(1),
  title: z.string().min(1),
  title_en: z.string().min(1),
  status: z.enum(['enforced', 'advisory', 'degraded']),
  evidence: z.string().min(1),
})
export type ProcurementSecurityControl = z.infer<typeof ProcurementSecurityControlSchema>

export const ProcurementKitSchema = z.object({
  schema: z.literal(PROCUREMENT_KIT_SCHEMA),
  owner_ref: z.string().min(1),
  generated_at: z.string().min(1),
  deployment_mode: z.enum(['local_pglite', 'self_hosted_postgres', 'managed_cloud']),
  version: z.string().min(1),
  audit_chain_valid: z.boolean(),
  audit_entries_count: z.number().int().nonnegative(),
  dlp_enforced: z.boolean(),
  ssrf_pinned: z.boolean(),
  zero_port_nodes_count: z.number().int().nonnegative(),
  security_controls: z.array(ProcurementSecurityControlSchema).min(1),
  redacted_markdown: z.string().min(1),
})
export type ProcurementKit = z.infer<typeof ProcurementKitSchema>

// ---------------------------------------------------------------- Pure DOM-Free Helpers

const SAFE_SLUG_RE = /^[a-zA-Z0-9_-]{1,80}$/

/**
 * Builds a canonical `lares://import?...` deep-link URL safe for social sharing and desktop handoff.
 */
export function buildLaresImportDeepLink(input: {
  packId?: string
  ref?: string
  shareSlug?: string
}): string {
  const params = new URLSearchParams()
  if (input.packId && SAFE_SLUG_RE.test(input.packId)) {
    params.set('pack', input.packId)
  }
  if (input.ref && SAFE_SLUG_RE.test(input.ref)) {
    params.set('ref', input.ref)
  }
  if (input.shareSlug && SAFE_SLUG_RE.test(input.shareSlug)) {
    params.set('share', input.shareSlug)
  }
  const qs = params.toString()
  return qs ? `lares://import?${qs}` : 'lares://import'
}

/**
 * Computes a deterministic, bounded ROI multiple (`totalSavedUsd / max(actualSpendUsd, 1)`), rounded to 1 decimal.
 */
export function computeRoiNetMultiple(totalSavedUsd: number, actualSpendUsd: number): number {
  const safeSaved = Number.isFinite(totalSavedUsd) && totalSavedUsd > 0 ? totalSavedUsd : 0
  const denominator = Number.isFinite(actualSpendUsd) && actualSpendUsd >= 1 ? actualSpendUsd : 1
  return Math.round((safeSaved / denominator) * 10) / 10
}
