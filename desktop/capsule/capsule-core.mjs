// Pure capsule view logic (no DOM, no network) so it can be unit-tested with `node --test`.

export const LOCKED_TEXT = '已保护（锁屏）'
export const MAX_AVATARS = 4
const IDLE_ACTIVITIES = new Set(['idle', 'napping', 'coffee'])
const PENDING_INTENT = new Set(['awaiting_approval'])
const RECONCILE_ONLY = new Set(['unknown', 'reconcile_required'])

/** Only intents/approvals/steward proposals that need a human count as Needs You. */
export function needsYouItems(snapshot) {
  const intents = Array.isArray(snapshot?.action_intents) ? snapshot.action_intents : []
  const approvals = Array.isArray(snapshot?.approvals) ? snapshot.approvals : []
  const proposals = Array.isArray(snapshot?.steward_proposals) ? snapshot.steward_proposals : []
  const items = []
  for (const i of intents) {
    if (RECONCILE_ONLY.has(i.status)) items.push({ kind: 'reconcile', ref: i.resource_id, title: i.preview_title ?? '结果未知', intent: i, at: i.updated_at })
    else if (PENDING_INTENT.has(i.status)) items.push({ kind: 'intent', ref: i.resource_id, title: i.preview_title ?? '待确认', redacted: i.redacted_preview, intent: i, at: i.updated_at })
  }
  for (const a of approvals) {
    if (a.status === 'unknown') items.push({ kind: 'reconcile', ref: a.approval_ref, title: '审批结果未知', at: a.updated_at })
    else if (a.status === 'pending') items.push({ kind: 'run_approval', ref: a.approval_ref, title: a.subagent_label ?? 'Run 审批', hardStop: Boolean(a.hard_stop), at: a.updated_at })
  }
  for (const p of proposals) {
    if (p.status === 'unknown' || p.reconcile_required) items.push({ kind: 'reconcile', ref: p.proposal_ref, title: p.title ?? '整理执行结果未知', at: p.updated_at })
    else if (p.status === 'pending_approval') items.push({ kind: 'steward_proposal', ref: p.proposal_ref, title: p.title ?? '管家整理提案', hardStop: true, at: p.updated_at })
  }
  return items
}

const rank = (it) => (it.kind === 'reconcile' ? 0 : it.kind === 'intent' && it.intent?.risk_tier === 1 ? 1 : 2)

/** Most urgent first: reconcile, then Tier 1 (inline-approvable), then anything else; newest first inside a rank. */
export function pickUrgent(items) {
  return [...items].sort((a, b) => rank(a) - rank(b) || Date.parse(b.at ?? 0) - Date.parse(a.at ?? 0))[0] ?? null
}

/** Tier 1 intents are approved inline; Tier 2+/run approvals/Steward Hard-Stop open the main window; unknown only reconciles. */
export function actionFor(item) {
  if (!item) return 'none'
  if (item.kind === 'reconcile') return 'reconcile'
  if (item.kind === 'intent' && item.intent?.risk_tier === 1) return 'approve'
  return 'open_main'
}

/** Summary badge for pending Steward and Hard-Stop approvals. */
export function approvalBadge(items) {
  let stewardCount = 0
  let hardStopCount = 0
  let reconcileRequired = false
  for (const it of items ?? []) {
    if (it.kind === 'reconcile') reconcileRequired = true
    else if (it.kind === 'steward_proposal') {
      stewardCount++
      hardStopCount++
    } else if (it.hardStop || (it.kind === 'intent' && (it.intent?.risk_tier ?? 0) >= 2)) {
      hardStopCount++
    }
  }
  return { stewardCount, hardStopCount, reconcileRequired }
}

export function microAvatars(stage, roster) {
  const names = new Map((roster ?? []).map((r) => [r.bot_ref, r.role_title]))
  const active = (stage?.actors ?? []).filter((a) => !IDLE_ACTIVITIES.has(a.activity) && a.zone !== 'cozy_lounge')
  const label = (ref) => (names.get(ref) ?? ref).replace(/^bot_/, '')
  return {
    shown: active.slice(0, MAX_AVATARS).map((a) => ({ bot_ref: a.bot_ref, label: label(a.bot_ref), initial: Array.from(label(a.bot_ref))[0] ?? '?', activity: a.activity })),
    extra: Math.max(0, active.length - MAX_AVATARS),
  }
}

/**
 * state: { locked, online, snapshot, stage, roster }.
 * Locked redacts everything and disables capture/approve; offline shows no data and no writes.
 */
export function capsuleView(state) {
  if (state.locked) {
    return { mode: 'locked', avatars: { shown: [], extra: 0 }, count: null, urgent: null, action: 'none', badge: null, summary: LOCKED_TEXT, captureEnabled: false }
  }
  if (!state.online) {
    return { mode: 'offline', avatars: { shown: [], extra: 0 }, count: null, urgent: null, action: 'none', badge: null, summary: '控制面离线', captureEnabled: true }
  }
  const items = needsYouItems(state.snapshot)
  const urgent = pickUrgent(items)
  const action = actionFor(urgent)
  return {
    mode: action === 'reconcile' ? 'reconcile' : 'live',
    avatars: microAvatars(state.stage, state.roster),
    count: items.length,
    urgent,
    action,
    badge: approvalBadge(items),
    summary: urgent ? urgent.title : '暂无待你处理',
    captureEnabled: true,
  }
}

/** Opaque capture refs only; never anything that looks like a host path. */
export function isCaptureRef(ref) {
  return typeof ref === 'string' && /^pa-local:\/\/capture\/[A-Za-z0-9_]+$/.test(ref)
}

export function isLockedError(err) {
  return /423|Locked/i.test(String(err?.message ?? err ?? ''))
}
