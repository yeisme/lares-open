import { capsuleView, isCaptureRef, isLockedError } from '/capsule-core.mjs'

const $ = (id) => document.getElementById(id)
const root = $('capsule')
const POLL_MS = 5000
const PREF_KEY = 'pa.capsule.space'
const state = { locked: false, online: false, snapshot: null, stage: null, roster: [], space: null, capture: null, busy: false }

const native = (method, ...args) => (globalThis.mygo ? globalThis.mygo.call(`NativeAssistant.${method}`, ...args) : Promise.reject(new Error('native host unavailable')))
const key = () => `cap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function api(path, init = {}) {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: { Accept: 'application/json', 'X-User-Ref': 'yeisme', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.idem ? { 'Idempotency-Key': init.idem } : {}), ...(init.ifMatch ? { 'If-Match': init.ifMatch } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  })
  if (!res.ok) throw new Error(`${res.status}`)
  return res.status === 204 ? null : res.json()
}

function render() {
  const v = capsuleView(state)
  root.dataset.mode = v.mode
  const av = $('avatars')
  av.replaceChildren(
    ...v.avatars.shown.map((a) => Object.assign(document.createElement('li'), { textContent: a.initial, title: a.label })),
    ...(v.avatars.extra ? [Object.assign(document.createElement('li'), { textContent: `+${v.avatars.extra}` })] : []),
  )
  if (v.mode === 'locked') av.replaceChildren(Object.assign(document.createElement('li'), { textContent: '•', title: '已保护' }))
  const needs = $('needs')
  needs.textContent = v.count === null ? '—' : String(v.count)
  needs.setAttribute('aria-label', v.count === null ? '待处理数量已保护' : `需要你处理 ${v.count} 项`)
  $('summary').textContent = v.summary
  const act = $('act')
  act.hidden = v.action === 'none'
  act.dataset.action = v.action
  act.textContent = v.action === 'approve' ? '批准' : v.action === 'reconcile' ? '对账' : '打开'
  act.disabled = state.busy
  $('shot').disabled = !v.captureEnabled || state.busy
  $('shot-menu').hidden = !state.capture
}

async function refresh() {
  try {
    const caps = await native('GetCapsuleSpec').catch(() => null)
    state.locked = Boolean(caps?.locked)
    if (state.locked) {
      state.snapshot = null; state.stage = null; state.capture = null
      return render()
    }
    const [snap, spaces] = await Promise.all([api('/v1/ui/snapshot'), api('/v1/social/spaces').catch(() => null)])
    state.snapshot = snap
    state.online = true
    const list = Array.isArray(spaces) ? spaces : spaces?.spaces ?? []
    const pref = localStorage.getItem(PREF_KEY)
    state.space = list.find((s) => s.space_ref === pref) ?? list[0] ?? null
    state.roster = state.space?.roster ?? []
    state.stage = state.space ? await api(`/v1/social/spaces/${encodeURIComponent(state.space.space_ref)}/stage`).then((r) => r.stage ?? r).catch(() => null) : null
  } catch {
    state.online = false
    state.snapshot = null
  }
  render()
}

async function onAct() {
  const item = capsuleView(state).urgent
  const action = capsuleView(state).action
  if (!item || action === 'none') return
  if (action === 'open_main') return void native('OpenMainWindow').catch(() => {})
  state.busy = true; render()
  try {
    if (action === 'approve') {
      const i = item.intent
      await api(`/api/v1/action-intents/${encodeURIComponent(i.resource_id)}/approve`, { method: 'POST', idem: key(), ifMatch: String(i.revision), body: { intent_revision: i.revision, payload_digest: i.payload_digest, decision: 'approve', authentication: { method: 'device_unlock', proof_ref: 'capsule_tier1_inline' } } })
    } else {
      await api(`/api/v1/reconcile/intent/${encodeURIComponent(item.ref)}`, { method: 'POST', idem: key() })
    }
  } catch { /* the next poll shows the true state; never retry blindly */ }
  state.busy = false
  await refresh()
}

async function onShot() {
  state.busy = true; render()
  try {
    const res = await native('CaptureScreenRegion')
    state.capture = isCaptureRef(res?.ref) ? res.ref : null
  } catch (err) {
    if (isLockedError(err)) state.locked = true
    state.capture = null
  }
  state.busy = false
  render()
}

async function deliver(kind) {
  const ref = state.capture
  if (!ref) return
  state.busy = true; render()
  try {
    if (kind === 'group' && state.space?.group_refs?.[0]) {
      await api(`/v1/social/groups/${encodeURIComponent(state.space.group_refs[0])}/messages`, { method: 'POST', idem: key(), body: { text: `[截图] ${ref}` } })
    } else if (kind === 'quest') {
      await api('/v1/missions', { method: 'POST', idem: key(), body: { title: `截图任务 ${ref.slice(-6)}`, contributors: [] } })
    }
    state.capture = null
  } catch { /* keep the capture so the user can retry the delivery, not the capture */ }
  state.busy = false
  render()
}

$('act').addEventListener('click', onAct)
$('shot').addEventListener('click', onShot)
$('needs').addEventListener('click', () => native('OpenMainWindow').catch(() => {}))
$('to-group').addEventListener('click', () => deliver('group'))
$('to-quest').addEventListener('click', () => deliver('quest'))
$('shot-cancel').addEventListener('click', () => { state.capture = null; render() })
globalThis.addEventListener('keydown', (e) => { if (e.key === 'Escape') { state.capture ? ((state.capture = null), render()) : native('ToggleCapsule').catch(() => {}) } })
render()
refresh()
setInterval(refresh, POLL_MS)
