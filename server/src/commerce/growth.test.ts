import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LICENSE_PLAN_FEATURES, type LicensePayload } from '../../../packages/contracts/src/commercial-growth.js'
import { ControlPlane } from '../core.js'
import { createHttpHandler } from '../http/server.js'
import { createPgliteAssistantDb } from '../db/client.js'
import { PostgresStore } from '../persistence.js'
import { PersonalAssistantMcpServer } from '../mcp.js'
import { executeCliArgs } from '../cli.js'
import { OFFICIAL_LARES_PACKS } from '../packs/service.js'
import { runTrial } from '../packs/trial.js'
import { createShare } from '../share/service.js'
import {
  activateLicense,
  generateLicenseKeyPair,
  issueLicense,
  licenseStatus,
  revokeLicense,
  updateBrand,
  verifyLicense,
} from './license.js'
import { createCheckout, handlePolarWebhook } from './polar.js'

const pair = generateLicenseKeyPair()
const day = 86_400_000, now = Date.now()
const payload: LicensePayload = {
  schema: 'lares.license.v1',
  license_id: 'test_founding_1',
  plan: 'pro_lifetime_founding',
  tier: 'pro',
  holder_email_masked: '***',
  seat_limit: 1,
  issued_at: new Date(now - 2 * day).toISOString(),
  expires_at: new Date(now - day).toISOString(),
  grace_days: 14,
  features: [...LICENSE_PLAN_FEATURES.pro_lifetime_founding],
  founding_seat: 1,
}
const vars = [
  'LARES_LICENSE_PUBLIC_KEY',
  'LARES_LICENSE_PRIVATE_KEY',
  'LARES_POLAR_WEBHOOK_SECRET',
  'LARES_POLAR_PRODUCT_PRO_MONTHLY',
  'LARES_POLAR_PRODUCT_PRO_LIFETIME_FOUNDING',
  'LARES_POLAR_ACCESS_TOKEN',
  'PA_AUTH_MODE',
  'LARES_ENABLE_COMMERCE',
]
let old: (string | undefined)[], control: ControlPlane
beforeEach(() => {
  old = vars.map((k) => process.env[k])
  for (const k of vars) delete process.env[k]
  process.env.LARES_LICENSE_PUBLIC_KEY = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  process.env.LARES_LICENSE_PRIVATE_KEY = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  process.env.PA_AUTH_MODE = 'dev_owner'
  process.env.LARES_ENABLE_COMMERCE = '0'
  control = new ControlPlane()
})
afterEach(() => {
  control.dispose()
  vars.forEach((k, i) => {
    if (old[i] === undefined) delete process.env[k]
    else process.env[k] = old[i]
  })
})

test('trusted Ed25519 keys, grace boundary, downgrade, owner binding and revocation', () => {
  const key = issueLicense(payload)
  expect(verifyLicense(key)).toEqual(payload)
  expect(verifyLicense(key, pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'))).toEqual(
    payload,
  )
  const parts = key.split('.')
  const changed = Buffer.from(JSON.stringify({ ...payload, expires_at: null })).toString('base64url')
  expect(() => verifyLicense([parts[0], changed, parts[2]].join('.'))).toThrow()
  expect(() => verifyLicense(key, generateLicenseKeyPair().publicKey)).toThrow()
  expect(activateLicense(control, 'a', key)).toMatchObject({
    state: 'grace_offline',
    grace_days_remaining: 13,
    founding_seats_remaining: 199,
  })
  expect(licenseStatus(control, 'a', now - day).state).toBe('active')
  expect(licenseStatus(control, 'a', now + 13 * day).state).toBe('grace_offline')
  const goal = control.createGoal('a', { title: 'Keep', success_criteria: 'Evidence' })
  expect(licenseStatus(control, 'a', now + 13 * day + 1)).toMatchObject({
    state: 'expired',
    plan: 'free',
    effective_features: ['core_local_byok'],
    data_preserved_on_expiry: true,
  })
  expect(control.store.goals.has(goal.ref)).toBe(true)
  expect(() => activateLicense(control, 'b', key)).toThrow()
  expect(licenseStatus(control, 'a').referral.code).toMatch(/^LARES-[A-F0-9]{8}$/)
  expect(licenseStatus(control, 'a').referral.code).not.toBe(licenseStatus(control, 'b').referral.code)
  expect(revokeLicense(control, 'a').state).toBe('revoked')
  expect(() => activateLicense(control, 'a', key)).toThrow()
})

test('checkout requires configured products and preserves confirmed provider URL and owner metadata', async () => {
  await expect(createCheckout('a', { plan: 'pro_monthly' })).rejects.toMatchObject({
    status: 501,
    code: 'polar_unconfigured',
  })
  process.env.LARES_POLAR_ACCESS_TOKEN = 'fixture'
  process.env.LARES_POLAR_PRODUCT_PRO_MONTHLY = 'prod_month'
  const send = async (url: unknown, init?: RequestInit) => {
    expect(url).toBe('https://api.polar.sh/v1/checkouts/')
    expect(JSON.parse(String(init?.body))).toMatchObject({
      products: ['prod_month'],
      external_customer_id: 'a',
      metadata: { owner_ref: 'a', referral_code: 'LARES-12345678' },
    })
    return Response.json({
      url: 'https://checkout.polar.sh/fixture',
      expires_at: new Date(now + day).toISOString(),
    })
  }
  expect(await createCheckout('a', { plan: 'pro_monthly', referral_code: 'LARES-12345678' }, send as typeof fetch))
    .toMatchObject({ provider: 'polar_mor', price_usd: 19 })
})

function webhook(type: string, data: object, id: string, age = 0, valid = true) {
  const bytes = JSON.stringify({ type, data }), timestamp = String(Math.floor(Date.now() / 1000) - age)
  const mac = createHmac('sha256', valid ? 'fixture-key' : 'wrong-key').update(id + '.' + timestamp + '.' + bytes)
    .digest('base64')
  return new Request('http://local/v1/webhooks/polar', {
    method: 'POST',
    body: bytes,
    headers: { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': 'v1,' + mac },
  })
}
test('public Polar webhook authenticates raw bytes before dedupe and scopes each subscription revocation', async () => {
  const handle = createHttpHandler(control)
  process.env.LARES_POLAR_WEBHOOK_SECRET = 'whsec_' + Buffer.from('fixture-key').toString('base64')
  process.env.LARES_POLAR_PRODUCT_PRO_MONTHLY = 'prod_month'
  process.env.LARES_POLAR_PRODUCT_PRO_LIFETIME_FOUNDING = 'prod_founding'
  const sub = {
    id: 'sub_1',
    customer: { external_id: 'a' },
    product_id: 'prod_month',
    current_period_end: new Date(now + day).toISOString(),
  }
  expect((await handle(webhook('subscription.active', sub, 'bad', 301)))?.status).toBe(401)
  expect((await handle(webhook('subscription.active', sub, 'ok', 0, false)))?.status).toBe(401)
  expect((await handle(webhook('subscription.active', sub, 'ok')))?.status).toBe(200)
  expect(await (await handle(webhook('subscription.active', sub, 'ok')))!.json()).toMatchObject({
    duplicate: true,
  })
  expect(licenseStatus(control, 'a').plan).toBe('pro_monthly')
  expect((await handle(webhook('subscription.revoked', sub, 'revoked')))?.status).toBe(200)
  expect(licenseStatus(control, 'a').state).toBe('revoked')
  await handle(webhook('subscription.active', sub, 'delayed'))
  expect(licenseStatus(control, 'a').state).toBe('revoked')
  const order = {
    id: 'order2',
    product_id: 'prod_founding',
    metadata: { owner_ref: 'a', referral_code: licenseStatus(control, 'b').referral.code },
    currency: 'usd',
    net_amount: 14000,
  }
  await handle(webhook('order.paid', order, 'paid'))
  await handle(webhook('order.paid', order, 'same-order-new-delivery'))
  expect(licenseStatus(control, 'b').referral).toMatchObject({ referred_count: 1, earned_credit_usd: 42 })
  expect(licenseStatus(control, 'a')).toMatchObject({
    plan: 'pro_lifetime_founding',
    founding_seat: 1,
    founding_seats_remaining: 199,
  })
  expect((await handle(webhook('subscription.revoked', sub, 'revoked-again')))?.status).toBe(200)
  expect(licenseStatus(control, 'a').plan).toBe('pro_lifetime_founding')
})

test('concurrent founding purchases cannot overbook the final signed seat', async () => {
  process.env.LARES_POLAR_WEBHOOK_SECRET = 'whsec_' + Buffer.from('fixture-key').toString('base64')
  process.env.LARES_POLAR_PRODUCT_PRO_LIFETIME_FOUNDING = 'founding'
  for (let seat = 1; seat < 200; seat++) {
    const grant = { ...payload, founding_seat: seat, license_id: 'historical-' + seat }
    control.store.licenses.set(grant.license_id, {
      owner: 'owner-' + seat,
      key: issueLicense(grant),
      payload: grant,
      active: true,
      revoked: false,
    })
  }
  const handle = createHttpHandler(control)
  const deliveries = [1, 2].map((n) =>
    handle(
      webhook(
        'order.paid',
        { id: 'order-' + n, product_id: 'founding', metadata: { owner_ref: 'new-' + n } },
        'event-' + n,
      ),
    )
  )
  const responses = await Promise.all(deliveries)
  expect(responses.map((r) => r!.status).sort()).toEqual([200, 409])
  expect([...control.store.licenses.values()].filter((row) => row.payload.founding_seat === 200)).toHaveLength(1)
  expect(control.store.polarWebhookIds.size).toBe(1)
})

test('all seven trials are dry runs, limited per owner/pack; HTTP locks, CLI and MCP use the same state', async () => {
  const handle = createHttpHandler(control)
  const pack = OFFICIAL_LARES_PACKS[0]!.pack_id, url = 'http://local/v1/packs/' + pack + '/trial'
  const call = (method: string, path = url, body?: object) =>
    handle(new Request(path, { method, headers: { 'x-user-ref': 'a' }, body: body && JSON.stringify(body) }))
  const before = [control.store.goals.size, control.store.bots.size]
  for (const p of OFFICIAL_LARES_PACKS) {
    expect(runTrial(control, 'a', p.pack_id, {})).toMatchObject({
      dry_run: true,
      pack_name: p.name,
      trial_runs_used: 1,
    })
  }
  expect(OFFICIAL_LARES_PACKS).toHaveLength(7)
  const cli = await executeCliArgs(['pack', 'trial', pack, '--json', '--idempotency-key', 'two'], control, 'a')
  expect(JSON.parse(cli.stdout).data.trial_runs_used).toBe(2)
  const mcp = new PersonalAssistantMcpServer(control, 'a')
  expect(await mcp.execute('a', { action: 'pack.trial', params: { pack_id: pack }, idempotency_key: 'two' }))
    .toMatchObject({ data: { trial_runs_used: 2 } })
  expect(await (await call('POST'))!.json()).toMatchObject({ trial_runs_used: 3 })
  expect((await call('POST'))!.status).toBe(403)
  expect(runTrial(control, 'b', pack, {}).trial_runs_used).toBe(1)
  expect([control.store.goals.size, control.store.bots.size]).toEqual(before)
  expect((await call('PATCH', 'http://local/v1/commercial/whitelabel', { enabled: true }))!.status).toBe(403)
  const key = issueLicense(payload)
  expect((await call('POST', 'http://local/v1/commercial/license/activate', { license_key: key }))!.status).toBe(
    200,
  )
  expect(await (await call('POST'))!.json()).toMatchObject({ trial_runs_used: 4, unlimited: true })
  expect((await call('PATCH', 'http://local/v1/commercial/whitelabel', { enabled: true }))!.status).toBe(200)
  control.store.deviceLocked.set('a', true)
  expect((await call('PATCH', 'http://local/v1/commercial/whitelabel', { enabled: false }))!.status).toBe(423)
  expect((await call('DELETE', 'http://local/v1/commercial/license'))!.status).toBe(423)
  expect(await (await call('GET', 'http://local/v1/commercial/license'))!.json()).toMatchObject({
    whitelabel: { enabled: true },
  })
  expect((await executeCliArgs(['roi', '--json'], control, 'a')).exitCode).toBe(0)
  expect((await executeCliArgs(['audit', 'procurement-kit', '--json'], control, 'a')).exitCode).toBe(0)
})

test('PGlite cold restart retains licenses, branding, trials, snapshots and processed webhook IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lares-growth-'))
  const open = async () => {
    const db = await createPgliteAssistantDb(dir)
    const store = await PostgresStore.open(db.db, 'a')
    return { db, store, cp: new ControlPlane(store) }
  }
  try {
    const first = await open()
    let ref = ''
    try {
      activateLicense(first.cp, 'a', issueLicense(payload))
      updateBrand(first.cp, 'a', { enabled: true, app_name: 'Example', hide_powered_by: true })
      runTrial(first.cp, 'a', 'pack_indie_saas_opc', {})
      ref = createShare(first.cp, 'a', {
        kind: 'roi_weekly_poster',
        source_ref: 'weekly',
        publish_public_route: false,
        custom_redact_terms: [],
      }).share_ref
      process.env.LARES_POLAR_WEBHOOK_SECRET = 'fixture-key'
      await handlePolarWebhook(first.cp, webhook('other', {}, 'remember'))
      await first.store.flushPersistence()
    } finally {
      first.cp.dispose()
      await first.db.close()
    }
    const second = await open()
    try {
      expect(licenseStatus(second.cp, 'a')).toMatchObject({
        state: 'grace_offline',
        whitelabel: { app_name: 'Example' },
      })
      expect(second.store.packTrials.size).toBe(1)
      expect(second.store.shareSnapshots.get(ref)).toMatchObject({
        powered_by_visible: false,
        publish_public_route: false,
      })
      expect(second.store.polarWebhookIds.has('remember')).toBe(true)
    } finally {
      second.cp.dispose()
      await second.db.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)
