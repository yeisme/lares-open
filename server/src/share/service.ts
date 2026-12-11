import { DEFAULT_OPPORTUNITY_DIMENSIONS } from '../../../packages/contracts/src/research-watch-venture.js'
import {
  buildLaresImportDeepLink,
  type ShareSnapshotCreateRequest,
  ShareSnapshotRecordSchema,
  ShareSnapshotSummarySchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { licenseStatus } from '../commerce/license.js'
import { assertDecisionWrite } from '../decisions/mutation.js'
import { OFFICIAL_LARES_PACKS } from '../packs/service.js'
import { roiLedger } from '../stats/roi-ledger.js'
import { buildSwarmViewProjection } from '../teams/swarm-board.js'
import { outboundDlp } from './dlp.js'
import { renderShare, type ShareContent } from './html-renderer.js'

const missing = () => new ControlPlaneApiError(404, 'share_not_found', 'Snapshot or source not found.')

function sourceLink(raw: string, redact: (s: string) => string) {
  try {
    const u = new URL(raw)
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return []
    u.search = ''
    u.hash = ''
    const decoded = decodeURIComponent(u.href)
    return redact(decoded) === decoded ? [u.href] : []
  } catch {
    return []
  }
}

export function createShare(control: ControlPlane, owner: string, input: ShareSnapshotCreateRequest) {
  assertDecisionWrite(control, owner)
  const brand = licenseStatus(control, owner)
  const dlp = outboundDlp(input.custom_redact_terms), clean = dlp.redact
  let content: ShareContent, sourceTitle: string
  if (input.kind === 'opportunity_matrix') {
    const m = control.store.opportunityMatrices.get(input.source_ref)
    if (!m || m.owner_ref !== owner) throw missing()
    sourceTitle = m.title
    const dims = DEFAULT_OPPORTUNITY_DIMENSIONS.map((d) => m.dimensions.find((v) => v.key === d.key) ?? d)
    content = {
      kind: input.kind,
      dimensions: dims.map((d) => ({ label: clean(d.label), weight: d.weight })),
      candidates: m.candidates.map((c) => ({
        title: clean(c.title),
        detail: clean(c.tagline + '\n' + c.rationale),
        scores: dims.map((d) => c.scores[d.key] ?? 0),
        links: c.source_urls.flatMap((u) => sourceLink(u, clean)),
      })),
    }
  } else if (input.kind === 'swarm_replay') {
    const team = buildSwarmViewProjection(control, owner, input.source_ref)
    sourceTitle = team.display_name
    const runSteps = [...control.store.runs.values()].filter((r) =>
      r.owner_ref === owner && r.team_ref === team.team_ref
    )
      .flatMap((r) => control.store.runSteps.get(r.ref) ?? [])
      .map((s) => ({ title: clean(s.title), detail: clean(s.detail ?? s.status), at: s.started_at }))
    content = {
      kind: input.kind,
      steps: [
        ...runSteps,
        ...team.board_messages.map((m) => ({
          title: clean(m.author.display_name),
          detail: clean(m.body),
          at: m.created_at,
        })),
        ...team.artifact_timeline.map((a) => ({ title: clean(a.title), detail: clean(a.kind), at: a.created_at })),
      ]
        .sort((a, b) => a.at.localeCompare(b.at)),
    }
  } else {
    sourceTitle = 'Weekly ROI report'
    content = { kind: input.kind, ledger: roiLedger(control, owner, 7) }
  }
  const slug = crypto.randomUUID()
  const pack = input.include_clone_pack_id ??
    (input.kind === 'opportunity_matrix' ? 'pack_ai_research_studio' : 'pack_indie_saas_opc')
  if (!OFFICIAL_LARES_PACKS.some((p) => p.pack_id === pack)) {
    throw new ControlPlaneApiError(400, 'invalid_clone_pack', 'Select an official clone pack.')
  }
  const link = buildLaresImportDeepLink({ packId: pack, ref: brand.referral.code, shareSlug: slug })
  const title = clean(input.title ?? sourceTitle)
  const brandName = clean(brand.whitelabel.enabled ? brand.whitelabel.app_name : 'Lares')
  const powered = !(brand.whitelabel.hide_powered_by &&
    brand.effective_features.some((f) => f === 'clean_brand_shares' || f === 'whitelabel_branding'))
  const html = renderShare(content, title, link, brandName, powered)
  dlp.assertSafe(html)
  const now = Date.now()
  const row = ShareSnapshotRecordSchema.parse({
    schema: 'lares.share_snapshot.v1',
    share_ref: 'share_' + slug,
    slug,
    owner_ref: owner,
    kind: input.kind,
    source_ref: clean(input.source_ref),
    title,
    deep_link_url: link,
    brand_name: brandName,
    powered_by_visible: powered,
    dlp_report: dlp.report,
    publish_public_route: input.publish_public_route,
    public_url: input.publish_public_route ? '/s/' + slug : null,
    standalone_html: html,
    created_at: new Date(now).toISOString(),
    expires_at: input.expires_in_days ? new Date(now + input.expires_in_days * 86_400_000).toISOString() : null,
  })
  dlp.assertSafe(row.source_ref)
  control.store.shareSnapshots.set(row.share_ref, row)
  control.store.onMutation()
  return row
}

export function getShare(control: ControlPlane, owner: string, ref: string) {
  const row = control.store.shareSnapshots.get(ref)
  if (!row || row.owner_ref !== owner) throw missing()
  return row
}
export function revokeShare(control: ControlPlane, owner: string, ref: string) {
  assertDecisionWrite(control, owner)
  const row = getShare(control, owner, ref)
  row.revoked_at ??= new Date().toISOString()
  control.store.onMutation()
  return { ...ShareSnapshotSummarySchema.parse(row), revoked: true as const }
}
export function listShares(control: ControlPlane, owner: string) {
  const items = [...control.store.shareSnapshots.values()].filter((r) => r.owner_ref === owner).reverse().map(
    (r) => ShareSnapshotSummarySchema.parse(r),
  )
  return { items, total: items.length }
}
