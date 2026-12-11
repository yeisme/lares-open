import test from 'node:test'
import assert from 'node:assert/strict'
import { actionFor, approvalBadge, capsuleView, isCaptureRef, isLockedError, LOCKED_TEXT, microAvatars, needsYouItems, pickUrgent } from './capsule-core.mjs'

const intent = (id, tier, status = 'awaiting_approval', at = '2026-11-11T08:00:00Z') => ({ resource_id: id, risk_tier: tier, status, preview_title: `事项 ${id}`, updated_at: at })
const snapshot = { action_intents: [intent('t2', 2), intent('t1', 1), intent('t1b', 1, 'awaiting_approval', '2026-11-11T09:00:00Z'), intent('done', 1, 'executed')], approvals: [{ approval_ref: 'ap1', status: 'pending', updated_at: '2026-11-11T10:00:00Z' }] }

test('counts only human-needed items and picks newest Tier 1 first', () => {
  const items = needsYouItems(snapshot)
  assert.equal(items.length, 4)
  assert.equal(pickUrgent(items).ref, 't1b')
})

test('Tier 2 and run approvals open the main window, Tier 1 approves inline', () => {
  assert.equal(actionFor(needsYouItems({ action_intents: [intent('a', 2)] })[0]), 'open_main')
  assert.equal(actionFor(needsYouItems({ action_intents: [intent('a', 1)] })[0]), 'approve')
  assert.equal(actionFor(needsYouItems({ approvals: [{ approval_ref: 'x', status: 'pending' }] })[0]), 'open_main')
})

test('unknown outranks everything and only reconciles', () => {
  const v = capsuleView({ online: true, snapshot: { action_intents: [intent('t1', 1), intent('u', 1, 'unknown')] } })
  assert.equal(v.mode, 'reconcile')
  assert.equal(v.action, 'reconcile')
  assert.equal(v.urgent.ref, 'u')
})

test('locked redacts avatars, count and summary and disables capture', () => {
  const v = capsuleView({ locked: true, online: true, snapshot, stage: { actors: [{ bot_ref: 'bot_a', zone: 'work_desks', activity: 'typing' }] } })
  assert.deepEqual([v.avatars.shown.length, v.count, v.urgent, v.action, v.summary, v.captureEnabled], [0, null, null, 'none', LOCKED_TEXT, false])
  assert.ok(!JSON.stringify(v).includes('事项'))
})

test('offline shows no data and no write action', () => {
  const v = capsuleView({ online: false, snapshot })
  assert.equal(v.mode, 'offline')
  assert.equal(v.action, 'none')
})

test('micro avatars cap at four and skip idle actors', () => {
  const actors = ['a', 'b', 'c', 'd', 'e'].map((r) => ({ bot_ref: `bot_${r}`, zone: 'work_desks', activity: 'typing' }))
  actors.push({ bot_ref: 'bot_z', zone: 'cozy_lounge', activity: 'coffee' })
  const av = microAvatars({ actors }, [{ bot_ref: 'bot_a', role_title: '架构师' }])
  assert.equal(av.shown.length, 4)
  assert.equal(av.extra, 1)
  assert.equal(av.shown[0].initial, '架')
})

test('capture refs are opaque and 423 is recognised', () => {
  assert.ok(isCaptureRef('pa-local://capture/pa_cap_ab12'))
  assert.ok(!isCaptureRef('/home/me/shot.png'))
  assert.ok(isLockedError(new Error('423 Locked')))
})

test('steward proposals and hard-stop approvals open main window and populate badge', () => {
  const snap = {
    steward_proposals: [
      { proposal_ref: 'prop_1', status: 'pending_approval', title: '清理构建缓存', updated_at: '2026-11-27T08:00:00Z' },
      { proposal_ref: 'prop_done', status: 'executed', title: '已完成', updated_at: '2026-11-27T07:00:00Z' },
    ],
    approvals: [{ approval_ref: 'ap_hs', status: 'pending', hard_stop: true, subagent_label: 'Hard-Stop 审批', updated_at: '2026-11-27T09:00:00Z' }],
  }
  const items = needsYouItems(snap)
  assert.equal(items.length, 2)
  assert.equal(actionFor(items.find((i) => i.ref === 'prop_1')), 'open_main')
  const badge = approvalBadge(items)
  assert.deepEqual(badge, { stewardCount: 1, hardStopCount: 2, reconcileRequired: false })
  const locked = capsuleView({ locked: true, online: true, snapshot: snap })
  assert.equal(locked.badge, null)
})
