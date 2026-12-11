import { isMockRequested } from '@pa/api-client/mock-mode'
import { ApiHttpClient } from '@pa/api-client/http'
import { HttpCommercialGrowthClient } from '@pa/api-client/commercial-growth-api'
import type { ShareContent } from '@pa/api-client/commercial-share-export'
import { outboundDlp, renderShare, shareCsp } from '@pa/api-client/commercial-share-export'
import {
  buildLaresImportDeepLink,
  COMMERCIAL_GROWTH_API as api,
  computeRoiNetMultiple,
  LICENSE_PLAN_CATALOG,
  LICENSE_PLAN_FEATURES,
  LICENSE_PLAN_TIER,
  type LicensePlan,
  LicenseStatusSchema,
  type PackTrialReceipt,
  PackTrialReceiptSchema,
  PackTrialRequestSchema,
  PackTrialStatusSchema,
  PolarCheckoutRequestSchema,
  ShareSnapshotCreateRequestSchema,
  type ShareSnapshotRecord,
  ShareSnapshotRecordSchema,
  ShareSnapshotSummarySchema,
  WhiteLabelBrandSchema,
  WhiteLabelBrandUpdateSchema,
} from '@pa/contracts'

const at = '2026-12-01T12:00:00.000Z'
const packs = [
  'pack_indie_saas_opc',
  'pack_ai_research_studio',
  'pack_homelab_steward',
  'pack_side_hustle_scout',
  'pack_price_deal_sentinel',
  'pack_remote_job_radar',
  'pack_quant_data_brief',
]
const fail = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status })
const denied = () => fail(404, 'not_found')
function initial(owner: string) {
  return LicenseStatusSchema.parse({
    schema: 'lares.license_status.v1',
    owner_ref: owner,
    state: 'unconfigured',
    plan: 'free',
    tier: 'free',
    effective_features: LICENSE_PLAN_FEATURES.free,
    referral: {
      schema: 'lares.referral_profile.v1',
      code: 'LARES-A1B2C3D4',
      share_url: '/#/bots?ref=LARES-A1B2C3D4',
    },
    whitelabel: WhiteLabelBrandSchema.parse({ schema: 'lares.whitelabel_brand.v1' }),
    polar_configured: true,
    updated_at: at,
  })
}

function mockLedger(owner: string, days: number) {
  const daily = Array.from(
    { length: days },
    (_, i) => ({
      day: new Date(Date.parse(at) - (days - i - 1) * 86400000).toISOString().slice(0, 10),
      zero_llm_skipped_checks: 2,
      saved_usd: 0.038,
      actual_spend_usd: 0.05,
    }),
  )
  const saved = days * 0.038 + 30
  return {
    schema: 'lares.roi_savings_ledger.v1',
    owner_ref: owner,
    window_days: days,
    assumptions: {},
    zero_llm_skipped_checks: 2 * days,
    zero_llm_saved_usd: days * 0.03,
    gd1_zero_output_calls: days,
    gd1_saved_usd: days * 0.008,
    completed_goals_count: 1,
    active_watchers_count: 1,
    estimated_hours_saved: 0.5,
    estimated_labor_value_usd: 30,
    actual_llm_spend_usd: days * 0.05,
    total_saved_usd: saved,
    net_roi_multiple: computeRoiNetMultiple(saved, days * 0.05),
    daily_series: daily,
    weekly_highlights: ['Example: half an hour saved on one completed goal.'],
    generated_at: at,
  }
}

/** Explicit demo credentials are namespaced so live license keys are never accepted by the mock. */
export const MOCK_FOUNDING_LICENSE = 'mock_license_pro_lifetime_founding'
export class MockCommercialGrowthClient extends HttpCommercialGrowthClient {
  constructor(search?: string, owner = 'mock') {
    if (!isMockRequested(search)) throw new Error('Mock commercial growth requires ?mode=mock.')
    const handle = createCommercialGrowthMock(search)
    super(
      new ApiHttpClient({
        defaultHeaders: { 'x-user-ref': owner },
        fetch: (async (input, init) => await handle(input, init) ?? denied()) as typeof fetch,
      }),
    )
  }
}

export function createCommercialGrowthMock(search?: string, clock: () => number = () => Date.parse(at)) {
  const licenses = new Map<string, ReturnType<typeof initial>>()
  const trials = new Map<string, PackTrialReceipt>(), shares = new Map<string, ShareSnapshotRecord>()
  const receipts = new Map<string, { input: string; response: Response }>()
  let serial = 0
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | undefined> => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
    if (!isMockRequested(search ?? (url.searchParams.has('mode') ? url.search : undefined))) return
    const p = url.pathname
    if (
      !/^\/(?:s\/|v1\/(?:commercial\/|shares(?:\/|$)|packs\/[^/]+\/trial$|audit\/procurement-kit$|stats\/roi-ledger$))/
        .test(p)
    ) return
    const req = new Request(input instanceof Request ? input : url, init), m = req.method
    const owner = req.headers.get('x-user-ref') ?? 'mock'
    const license = licenses.get(owner) ?? initial(owner)
    licenses.set(owner, license)
    const readOnly = m === 'GET', key = req.headers.get('idempotency-key')
    const receipt = JSON.stringify([owner, p, m, key])
    const raw = req.body ? await req.text() : ''
    if (!readOnly && key && receipts.has(receipt)) {
      const saved = receipts.get(receipt)!
      return saved.input === raw ? saved.response.clone() : fail(409, 'idempotency_conflict')
    }
    function handle(): Response {
      const body = raw ? JSON.parse(raw) : {}
      if (p === api.license && readOnly) return Response.json(license)
      if ((p === api.licenseActivate && m === 'POST') || (p === api.license && m === 'DELETE')) {
        const plan = (m === 'DELETE'
          ? 'free'
          : LICENSE_PLAN_CATALOG.find((plan) =>
            'mock_license_' + plan.plan === body.license_key
          )?.plan) as LicensePlan | undefined
        if (!plan) {
          return fail(400, 'invalid_license')
        }
        const founding = plan === 'pro_lifetime_founding'
        Object.assign(license, {
          plan,
          state: plan === 'free' ? 'revoked' : 'active',
          tier: LICENSE_PLAN_TIER[plan],
          effective_features: [...LICENSE_PLAN_FEATURES[plan]],
          offline_verified: plan !== 'free',
          founding_seat: founding ? 1 : null,
          founding_seats_remaining: founding ? 199 : license.founding_seats_remaining,
          seat_limit: LICENSE_PLAN_CATALOG.find((v) =>
            v.plan === plan
          )!.seat_limit,
        })
        if (!license.effective_features.includes('whitelabel_branding')) {
          license.whitelabel = initial(owner).whitelabel
        }
        return Response.json(license)
      }
      if (p === api.checkout && m === 'POST') {
        const data = PolarCheckoutRequestSchema.parse(body)
        return Response.json({
          schema: 'lares.polar_checkout_intent.v1',
          provider: 'polar_mor',
          plan: data.plan,
          price_usd: LICENSE_PLAN_CATALOG.find((v) => v.plan === data.plan)!.price_usd,
          currency: 'USD',
          checkout_url: 'https://checkout.example.invalid/' + data.plan,
          expires_at: '2026-12-02T12:00:00.000Z',
          referral_code_applied: data.referral_code ?? null,
        })
      }
      if (p === api.whitelabel && m === 'PATCH') {
        if (!license.effective_features.includes('whitelabel_branding')) {
          return fail(403, 'whitelabel_feature_required')
        }
        Object.assign(license.whitelabel, WhiteLabelBrandUpdateSchema.parse(body), { updated_at: at })
        return Response.json(license)
      }
      if (p.endsWith('/trial')) {
        const pack = decodeURIComponent(p.split('/')[3]!), k = JSON.stringify([owner, pack]), last = trials.get(k)
        if (!packs.includes(pack)) return denied()
        const status = PackTrialStatusSchema.parse({
          pack_id: pack,
          trial_runs_used: last?.trial_runs_used ?? 0,
          unlimited: license.effective_features.includes('pro_packs_unlimited'),
          last_receipt: last ?? null,
        })
        if (readOnly) return Response.json(status)
        if (m !== 'POST') return fail(405, 'method_not_allowed')
        if (!status.unlimited && status.trial_runs_used >= 3) return fail(403, 'pack_trial_limit_reached')
        const sample = PackTrialRequestSchema.parse(body)
        const value = PackTrialReceiptSchema.parse({
          ...status,
          schema: 'lares.pack_trial_receipt.v1',
          trial_ref: 'trial_mock_' + ++serial,
          trial_runs_used: status.trial_runs_used + 1,
          pack_name: pack.replaceAll('_', ' '),
          dry_run: true,
          estimated_weekly_hours_saved: 0.5,
          sample_deliverable_markdown: '# ' + pack + ' preview\n\n' +
            (sample.sample_input ?? 'Review the weekly output before installation.'),
          created_at: at,
        })
        trials.set(k, value)
        return Response.json(value)
      }
      if (p === api.roiLedger && readOnly) {
        const days = Number(url.searchParams.get('days') ?? 30)
        return Number.isInteger(days) && days >= 1 && days <= 365
          ? Response.json(mockLedger(owner, days))
          : fail(400, 'invalid_argument')
      }
      if (p === api.procurementKit && readOnly) {
        return Response.json({
          schema: 'lares.procurement_kit.v1',
          owner_ref: owner,
          generated_at: at,
          deployment_mode: 'local_pglite',
          version: '1',
          audit_chain_valid: true,
          audit_entries_count: 4,
          dlp_enforced: true,
          ssrf_pinned: true,
          zero_port_nodes_count: 1,
          security_controls: [{
            control_id: 'dlp',
            title: '分享脱敏',
            title_en: 'Outbound DLP',
            status: 'enforced',
            evidence: 'Example snapshot scan',
          }],
          redacted_markdown: '# Procurement kit\n\nDemo audit chain: 4 verified entries.',
        })
      }
      if (p === api.shares && readOnly) {
        const items = [...shares.values()].filter((s) => s.owner_ref === owner).reverse().map((s) =>
          ShareSnapshotSummarySchema.parse(s)
        )
        return Response.json({ items, total: items.length })
      }
      if (p === api.shares && m === 'POST') {
        const data = ShareSnapshotCreateRequestSchema.parse(body), scanner = outboundDlp(data.custom_redact_terms)
        const title = scanner.redact(data.title ?? data.kind), source = scanner.redact(data.source_ref)
        const created = clock()
        const slug = 'mock_' + ++serial
        const pack = data.include_clone_pack_id ?? packs[0]
        if (!pack || !packs.includes(pack)) return fail(400, 'invalid_clone_pack')
        const link = buildLaresImportDeepLink({ packId: pack, ref: license.referral.code, shareSlug: slug })
        let content: ShareContent
        if (data.kind === 'opportunity_matrix') {
          content = {
            kind: data.kind,
            dimensions: ['Startup cost', 'Ease of setup', 'Monetization', 'Fit'].map((label) => ({
              label,
              weight: 25,
            })),
            candidates: [{
              title: 'Local inference',
              detail: scanner.redact('Requested by demo@example.org'),
              scores: [4, 3, 5, 4],
              links: ['https://example.org/'],
            }, { title: 'Private search', detail: 'Search fixture', scores: [3, 5, 4, 5], links: [] }],
          }
        } else if (data.kind === 'swarm_replay') {
          content = {
            kind: data.kind,
            steps: [{ title: 'Research', detail: scanner.redact('Request from demo@example.org'), at }, {
              title: 'Review',
              detail: 'Draft reviewed.',
              at,
            }],
          }
        } else content = { kind: data.kind, ledger: mockLedger(owner, 7) }
        const brand = scanner.redact(license.whitelabel.enabled ? license.whitelabel.app_name : 'Lares')
        const powered =
          !(license.whitelabel.hide_powered_by && license.effective_features.includes('clean_brand_shares'))
        const html = renderShare(content, title, link, brand, powered)
        scanner.scan(html)
        if (!scanner.report.passed) return fail(422, 'dlp_redaction_blocked')
        const value = ShareSnapshotRecordSchema.parse({
          schema: 'lares.share_snapshot.v1',
          share_ref: 'share_' + slug,
          slug,
          owner_ref: owner,
          source_ref: source,
          kind: data.kind,
          title,
          publish_public_route: data.publish_public_route,
          public_url: data.publish_public_route ? '/s/' + slug : null,
          deep_link_url: link,
          dlp_report: scanner.report,
          powered_by_visible: powered,
          brand_name: brand,
          standalone_html: html,
          created_at: new Date(created).toISOString(),
          expires_at: data.expires_in_days
            ? new Date(created + data.expires_in_days * 86400000).toISOString()
            : null,
        })
        shares.set(value.share_ref, value)
        return Response.json(value, { status: 201 })
      }
      const publicRoute = p.startsWith('/s/'), ref = decodeURIComponent(p.split('/').pop()!)
      const row = shares.get(publicRoute ? 'share_' + ref : ref)
      if (!row) return denied()
      if (publicRoute && readOnly && row.publish_public_route) {
        if (row.revoked_at || (row.expires_at && Date.parse(row.expires_at) <= clock())) return fail(410, 'gone')
        return new Response(row.standalone_html, {
          headers: {
            'content-type': 'text/html',
            'content-security-policy': shareCsp,
            'referrer-policy': 'no-referrer',
            'x-frame-options': 'DENY',
            'x-content-type-options': 'nosniff',
          },
        })
      }
      if (publicRoute || row.owner_ref !== owner) return denied()
      if (readOnly) return Response.json(row)
      if (m === 'DELETE') {
        row.revoked_at ??= at
        return Response.json({ ...ShareSnapshotSummarySchema.parse(row), revoked: true })
      }
      return denied()
    }
    try {
      const response = handle()
      if (key && !readOnly && response.ok) receipts.set(receipt, { input: raw, response: response.clone() })
      return response
    } catch {
      return fail(400, 'invalid_argument')
    }
  }
}
