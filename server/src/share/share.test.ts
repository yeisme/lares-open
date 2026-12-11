import { afterEach, beforeEach, expect, test } from 'bun:test'
import { type ControlPlane, createSeededControlPlane } from '../core.js'
import { createHttpHandler } from '../http/server.js'
import { runOpportunityMatrix } from '../research/opportunity-matrix.js'
import { watchersFor } from '../watchers/service.js'
import { outboundDlp } from './dlp.js'
import { shareCsp } from './html-renderer.js'
import { roiLedger } from '../stats/roi-ledger.js'

let plane: ControlPlane, handle: ReturnType<typeof createHttpHandler>, oldAuth: string | undefined
const owner = 'share-owner'
beforeEach(() => {
  oldAuth = process.env.PA_AUTH_MODE
  process.env.PA_AUTH_MODE = 'dev_owner'
  plane = createSeededControlPlane(undefined, owner)
  handle = createHttpHandler(plane)
})
afterEach(() => {
  plane.dispose()
  if (oldAuth === undefined) delete process.env.PA_AUTH_MODE
  else process.env.PA_AUTH_MODE = oldAuth
})
const call = async (method: string, path: string, body?: object, identity = owner) => {
  const response = await handle(
    new Request('http://local' + path, {
      method,
      headers: { 'x-user-ref': identity, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    }),
  )
  return response!
}
const make = (kind: string, ref: string, extra: object = {}) =>
  call('POST', '/v1/shares', { kind, source_ref: ref, ...extra })
test('DLP counts all six categories and blocks residual high-risk material', () => {
  const scanner = outboundDlp(['PrivateProject'])
  const text = scanner.redact(
    [
      'sk-test-private',
      'ghp_abcdefghijk',
      'AIzaabcdefghijk',
      'xoxb-abcdef',
      'Bearer abc123',
      'Cookie: sid=fixture',
      'user@example.org',
      '+1 (212) 555-0123',
      '192.168.1.12',
      '172.31.5.6',
      '10.4.5.6',
      '/Users/test/file',
      '/home/test/file',
      'C:\\dev\\source',
      'PrivateProject',
    ].join('\n'),
  )
  expect(text.split('\n').every((t) => t === '[redacted]')).toBe(true)
  expect(scanner.report.categories).toEqual({
    secret: 6,
    email: 1,
    phone: 1,
    private_ip: 3,
    host_path: 3,
    custom_term: 1,
  })
  scanner.assertSafe(text)
  const residual = scanner.redact('-----BEGIN PRIVATE KEY-----')
  expect(() => scanner.assertSafe(residual)).toThrow()
  expect(scanner.report.passed).toBe(false)
})
test('public HTML bypasses session auth, private downloads, revocation and expiry remain owner-scoped', async () => {
  const response = await make('roi_weekly_poster', 'weekly', {
    title: 'Weekly <report> user@example.org',
    expires_in_days: 1,
  })
  expect(response.status).toBe(201)
  const row = await response.json()
  expect(row.standalone_html).toContain('<svg')
  expect(row.standalone_html).toContain('lares://import?pack=')
  expect(row.standalone_html).toContain('&lt;report&gt;')
  expect(row.standalone_html).not.toContain('user@example.org')
  expect(await (await call('GET', '/v1/shares/' + row.share_ref)).json()).toEqual(row)
  expect((await (await call('GET', '/v1/shares')).json()).items[0].standalone_html).toBeUndefined()
  expect((await call('GET', '/v1/shares/' + row.share_ref, undefined, 'other')).status).toBe(404)
  expect((await call('DELETE', '/v1/shares/' + row.share_ref, undefined, 'other')).status).toBe(404)
  process.env.PA_AUTH_MODE = 'session'
  expect((await handle(new Request('http://local/v1/shares')))!.status).toBe(401)
  const request = new Request('http://local' + row.public_url, { headers: { cookie: 'pa_session=ignored' } })
  const get = request.headers.get.bind(request.headers)
  request.headers.get = (name) => {
    if (name.toLowerCase() === 'cookie') throw new Error('Public route accessed cookies')
    return get(name)
  }
  const pub = (await handle(request))!
  expect(await pub.text()).toBe(row.standalone_html)
  expect(pub.headers.get('content-security-policy')).toBe(shareCsp)
  for (
    const [k, v] of Object.entries({
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
  ) expect(pub.headers.get(k)).toBe(v)
  expect(pub.headers.has('set-cookie')).toBe(false)
  process.env.PA_AUTH_MODE = 'dev_owner'
  const privateRow = await (await make('roi_weekly_poster', 'weekly', { publish_public_route: false })).json()
  expect(privateRow.public_url).toBeNull()
  expect((await call('GET', '/s/' + privateRow.slug)).status).toBe(404)
  expect((await call('DELETE', '/v1/shares/' + row.share_ref)).status).toBe(200)
  expect((await handle(request))!.status).toBe(410)
  const exp = await (await make('roi_weekly_poster', 'weekly', { expires_in_days: 1 })).json()
  plane.store.shareSnapshots.get(exp.share_ref)!.expires_at = new Date(Date.now() - 1).toISOString()
  expect((await call('GET', exp.public_url)).status).toBe(410)
  const before = plane.store.shareSnapshots.size
  expect((await make('roi_weekly_poster', 'weekly', { title: '-----BEGIN PRIVATE KEY-----' })).status).toBe(422)
  expect(plane.store.shareSnapshots.size).toBe(before)
  plane.store.deviceLocked.set(owner, true)
  expect((await make('roi_weekly_poster', 'weekly')).status).toBe(423)
})
test('matrix sliders reorder sanitized real candidates; replay controls navigate recorded team steps', async () => {
  const matrix = await runOpportunityMatrix(plane, owner, {
    urls: ['https://example.org/a', 'https://example.org/b'],
  }, {
    env: {},
    bypassDecision: true,
    lookupFn: async () => [{ address: '1.1.1.1', family: 4 }],
    fetchImpl: async () => new Response('Public research sample'),
  })
  expect(matrix.candidates).toHaveLength(2)
  for (const [i, c] of matrix.candidates.entries()) {
    c.title = i === 0 ? 'Low entry cost' : 'Clear monetization'
    c.scores = {
      startup_cost: i === 0 ? 5 : 1,
      tech_barrier: 1,
      monetization_ease: i === 1 ? 5 : 1,
      personal_fit: 1,
    }
    c.rationale = 'PrivateProject for alice@example.org'
  }
  const record =
    await (await make('opportunity_matrix', matrix.matrix_ref, { custom_redact_terms: ['PrivateProject'] })).json()
  const { JSDOM } = require('jsdom')
  const matrixDom = new JSDOM(record.standalone_html, { runScripts: 'dangerously' })
  try {
    const doc = matrixDom.window.document,
      sliders = Array.from(doc.querySelectorAll('input')) as HTMLInputElement[]
    expect(sliders).toHaveLength(4)
    sliders.forEach((s) => {
      s.value = '0'
    })
    sliders[0]!.value = '100'
    sliders[0]!.dispatchEvent(new matrixDom.window.Event('input'))
    expect(doc.querySelector('li strong').textContent).toBe('Low entry cost')
    sliders[0]!.value = '0'
    sliders[2]!.value = '100'
    sliders[2]!.dispatchEvent(new matrixDom.window.Event('input'))
    expect(doc.querySelector('li strong').textContent).toBe('Clear monetization')
    expect(doc.querySelectorAll('circle')).toHaveLength(2)
    expect(record.standalone_html).not.toContain('PrivateProject')
    expect(doc.querySelector('li a').href).toContain('https://example.org/')
  } finally {
    matrixDom.window.close()
  }
  expect(
    (await call('POST', '/v1/shares', { kind: 'opportunity_matrix', source_ref: matrix.matrix_ref }, 'other'))
      .status,
  ).toBe(404)
  const team = [...plane.store.agentTeams.values()].find((t) => t.owner_ref === owner)!
  for (const msg of ['first note', 'second note']) {
    plane.store.addChatMessage('team', team.team_ref, {
      author: { kind: 'user', ref: owner },
      kind: 'text',
      body: msg,
    })
  }
  const replay = await (await make('swarm_replay', team.team_ref)).json()
  const dom = new JSDOM(replay.standalone_html, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document, step = doc.getElementById('step')
    step.value = step.max
    step.dispatchEvent(new dom.window.Event('input'))
    expect(doc.querySelector('article:not([hidden])').textContent).toContain('second note')
    doc.getElementById('play').click()
    expect(doc.getElementById('play').textContent).toBe('Pause')
    doc.getElementById('play').click()
    expect(doc.getElementById('play').textContent).toBe('Play')
  } finally {
    dom.window.close()
  }
})
test('ROI and procurement use scoped receipts, actual USD usage, completed goals and the audit chain', async () => {
  const base = roiLedger(plane, owner, 7)
  const watch = watchersFor(plane).create(owner, {
    display_name: 'Check',
    url: 'https://example.org',
    kind: 'url_diff',
  })
  const at = new Date().toISOString()
  for (const [ref, time] of [['new', at], ['old', '2020-12-01T00:00:00.000Z']] as const) {
    plane.store.watchReceipts.set(ref, {
      schema: 'lares.watch_check_receipt.v1',
      check_ref: ref,
      watch_ref: watch.watch_ref,
      status: 'unchanged',
      llm_tokens_used: 0,
      actions_dispatched: [],
      checked_at: time,
    })
  }
  const usage = {
    runtime_kind: 'pa_native' as const,
    outcome: 'ok' as const,
    model_ref: 'gemini-decision-1',
    output_tokens: 0,
    currency: 'USD',
    cost_minor: 55,
    cost_state: 'actual' as const,
  }
  plane.usage.recordUsage(owner, usage)
  plane.usage.recordUsage('other', usage)
  plane.usage.recordUsage(owner, { ...usage, model_ref: 'other', cost_state: 'estimated' })
  const g = plane.createGoal(owner, { title: 'Procurement', success_criteria: 'Reviewed' })
  plane.completeGoal(owner, g.ref, { summary: 'Reviewed' })
  const r = await (await call('GET', '/v1/stats/roi-ledger?days=7')).json()
  expect(r.zero_llm_skipped_checks - base.zero_llm_skipped_checks).toBe(1)
  expect(r.gd1_zero_output_calls - base.gd1_zero_output_calls).toBe(1)
  expect(r.completed_goals_count - base.completed_goals_count).toBe(1)
  expect(r.actual_llm_spend_usd - base.actual_llm_spend_usd).toBeCloseTo(0.55)
  expect(r.daily_series).toHaveLength(7)
  expect((await call('GET', '/v1/stats/roi-ledger?days=0')).status).toBe(400)
  const kit = await (await call('GET', '/v1/audit/procurement-kit')).json()
  expect(kit).toMatchObject({ owner_ref: owner, audit_chain_valid: true, dlp_enforced: true, ssrf_pinned: true })
  expect(kit.audit_entries_count).toBeGreaterThan(0)
  expect(kit.redacted_markdown).toContain('Audit chain')
})
