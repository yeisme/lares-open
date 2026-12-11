import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ControlPlane, FakeHermesAdapter, createServer } from '../core.js'
import { CommerceEntitlementService, LaresV4Store, localFirstUnlocked } from './index.js'

const localFirstEnv = (value: string | undefined) => {
  const prev = process.env.LARES_LOCAL_FIRST_UNLOCKED
  if (value === undefined) delete process.env.LARES_LOCAL_FIRST_UNLOCKED
  else process.env.LARES_LOCAL_FIRST_UNLOCKED = value
  return { [Symbol.dispose]() { if (prev === undefined) delete process.env.LARES_LOCAL_FIRST_UNLOCKED; else process.env.LARES_LOCAL_FIRST_UNLOCKED = prev } }
}

describe('de-monetization: local-first unlocked', () => {
  test('localFirstUnlocked is on by default and only an explicit opt-out disables it', () => {
    expect(localFirstUnlocked({})).toBe(true)
    for (const v of ['0', 'false', 'off', ' FALSE ']) expect(localFirstUnlocked({ LARES_LOCAL_FIRST_UNLOCKED: v })).toBe(false)
    for (const v of ['', '1', 'true', 'yes', 'anything-else']) expect(localFirstUnlocked({ LARES_LOCAL_FIRST_UNLOCKED: v })).toBe(true)
  })

  test('a BYOK quote can never 402 and carries deprecated_local_unlocked metadata', () => {
    const svc = new CommerceEntitlementService(new LaresV4Store())
    svc.now = () => new Date('2026-12-10T08:00:00Z')
    for (const op of ['video_t2v', 'image_single', 'hosted_webapp', 'drama_crew_batch'] as const) {
      const q = svc.quote('owner', { operation: op, lane: 'fast', ...(op === 'video_t2v' ? { resolution: '1080p', duration_s: 15 } : {}) })
      expect(q.billing_mode).toBe('self_hosted_byok')
      expect(q.tier_allowed).toBe(true)
      expect(q.budget_guard_action).not.toBe('upgrade_or_byok')
      expect(q.deprecated_local_unlocked).toBe(true)
      // charge() on a BYOK quote never throws 402: there is nothing to deduct.
      const charged = svc.charge('owner', { operation: op, lane: 'fast', ...(op === 'video_t2v' ? { resolution: '1080p', duration_s: 15 } : {}), confirmed: true })
      expect(charged.quote.tier_allowed).toBe(true)
      expect(charged.entitlement.billing_mode).toBe('self_hosted_byok')
    }
    svc.assertLocalRunUnlocked('owner', { operation: 'video_t2v', resolution: '1080p', duration_s: 15, lane: 'fast' })
  })

  test('localFirstStatus reports the invariant honestly for BYOK and managed_cloud', () => {
    const svc = new CommerceEntitlementService(new LaresV4Store())
    const byok = svc.localFirstStatus('o')
    expect(byok).toEqual({
      schema: 'assistant.commerce_local_first.v1', owner_ref: 'o', billing_mode: 'self_hosted_byok',
      local_first: true, deprecated_local_unlocked: true, local_runs_blocked: false,
    })
    svc.configureEntitlement('o', { billing_mode: 'managed_cloud', tier: 'free' })
    const cloud = svc.localFirstStatus('o')
    expect(cloud.billing_mode).toBe('managed_cloud')
    // The build is still de-monetized (flag stays true) but managed_cloud remains a paid lane by contract.
    expect(cloud.deprecated_local_unlocked).toBe(true)
    expect(cloud.local_first).toBe(false)
    // A managed_cloud quote never carries the local-unlocked marker.
    expect(svc.quote('o', { operation: 'image_single', lane: 'fast' }).deprecated_local_unlocked).toBeUndefined()
    // The tripwire is a no-op for managed_cloud owners.
    svc.assertLocalRunUnlocked('o', { operation: 'image_single', lane: 'fast' })
  })

  test('opting out (legacy) removes the marker without changing BYOK allow behaviour', () => {
    using _ = localFirstEnv('0')
    const svc = new CommerceEntitlementService(new LaresV4Store())
    const q = svc.quote('o', { operation: 'image_single', lane: 'fast' })
    expect(q.deprecated_local_unlocked).toBeUndefined()
    expect(q.tier_allowed).toBe(true) // BYOK was never charged; only the marker is gated
    expect(svc.localFirstStatus('o')).toMatchObject({ local_first: false, deprecated_local_unlocked: false, local_runs_blocked: true })
  })

  test('managed_cloud 402 path is untouched (existing commerce semantics preserved)', () => {
    const svc = new CommerceEntitlementService(new LaresV4Store())
    svc.configureEntitlement('o', { billing_mode: 'managed_cloud', tier: 'free' })
    const blocked = svc.quote('o', { operation: 'video_t2v', resolution: '1080p', duration_s: 15, lane: 'fast' })
    expect(blocked.tier_allowed).toBe(false)
    expect(blocked.budget_guard_action).toBe('upgrade_or_byok')
    expect(() => svc.charge('o', { operation: 'video_t2v', resolution: '1080p', duration_s: 15, lane: 'fast' })).toThrow(/Tier|credit|resolution/i)
  })
})

describe('de-monetization: HTTP surface stays backward compatible', () => {
  let server: ReturnType<typeof createServer>
  let base = ''
  let prevCommerce: string | undefined
  beforeAll(() => {
    prevCommerce = process.env.LARES_ENABLE_COMMERCE
    process.env.LARES_ENABLE_COMMERCE = '1'
    server = createServer(new ControlPlane(undefined, new FakeHermesAdapter()), 0, '127.0.0.1')
    base = `http://127.0.0.1:${server.port}`
  })
  afterAll(() => {
    server?.stop(true)
    if (prevCommerce === undefined) delete process.env.LARES_ENABLE_COMMERCE
    else process.env.LARES_ENABLE_COMMERCE = prevCommerce
  })

  test('GET /v1/commerce/entitlement keeps its schema and gains one additive key; /local-first is new', async () => {
    const h = { 'x-user-ref': 'demo-owner' }
    const ent = await (await fetch(`${base}/v1/commerce/entitlement`, { headers: h })).json() as Record<string, any>
    expect(ent.schema).toBe('assistant.commerce_entitlement.v1')
    expect(ent.billing_mode).toBe('self_hosted_byok')
    expect(ent.quotas.pro_packs).toBe(true)
    expect(ent.local_first).toEqual({ schema: 'assistant.commerce_local_first.v1', owner_ref: 'demo-owner', billing_mode: 'self_hosted_byok', local_first: true, deprecated_local_unlocked: true, local_runs_blocked: false })
    const lf = await (await fetch(`${base}/v1/commerce/local-first`, { headers: h })).json() as Record<string, any>
    expect(lf.schema).toBe('assistant.commerce_local_first.v1')
    expect(lf.local_runs_blocked).toBe(false)
    const quote = await (await fetch(`${base}/v1/commerce/quote`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'image_single', lane: 'fast' }) })).json() as Record<string, any>
    expect(quote.schema).toBe('assistant.commerce_quote.v1')
    expect(quote.tier_allowed).toBe(true)
    expect(quote.deprecated_local_unlocked).toBe(true)
    expect(quote.error).toBeUndefined()
  })
})
