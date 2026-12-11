import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  FOUNDING_MEMBER_SEAT_CAP,
  LICENSE_PLAN_CATALOG,
  LICENSE_PLAN_FEATURES,
  LICENSE_PLAN_TIER,
  type PolarCheckoutRequest,
  PolarCheckoutResponseSchema,
  REFERRAL_COMMISSION_RATE,
} from '../../../packages/contracts/src/commercial-growth.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { installLicense, issueLicense, referralCode } from './license.js'

const product = (plan: string) => process.env['LARES_POLAR_PRODUCT_' + plan.toUpperCase()]
const unconfigured = () =>
  new ControlPlaneApiError(501, 'polar_unconfigured', 'Configure Polar credentials and product mapping.')
const invalid = () => new ControlPlaneApiError(400, 'invalid_polar_event', 'Invalid Polar event data.')

export async function createCheckout(owner: string, input: PolarCheckoutRequest, send: typeof fetch = fetch) {
  const token = process.env.LARES_POLAR_ACCESS_TOKEN, id = product(input.plan)
  if (!token || !id) throw unconfigured()
  const endpoint = process.env.LARES_POLAR_SANDBOX === '1'
    ? 'https://sandbox-api.polar.sh'
    : 'https://api.polar.sh'
  const response = await send(endpoint + '/v1/checkouts/', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      products: [id],
      external_customer_id: owner,
      customer_email: input.customer_email,
      success_url: input.success_url,
      metadata: { owner_ref: owner, referral_code: input.referral_code },
    }),
  })
  if (!response.ok) {
    throw new ControlPlaneApiError(502, 'polar_checkout_failed', 'Polar did not confirm a checkout.')
  }
  const checkout = await response.json()
  if (
    !checkout || typeof checkout.url !== 'string' || !checkout.url.startsWith('https://') ||
    !Number.isFinite(Date.parse(checkout.expires_at))
  ) {
    throw new ControlPlaneApiError(502, 'polar_checkout_failed', 'Invalid Polar checkout response.')
  }
  return PolarCheckoutResponseSchema.parse({
    schema: 'lares.polar_checkout_intent.v1',
    plan: input.plan,
    provider: 'polar_mor',
    checkout_url: checkout.url,
    expires_at: checkout.expires_at,
    currency: 'USD',
    referral_code_applied: input.referral_code ?? null,
    price_usd: LICENSE_PLAN_CATALOG.find((p) => p.plan === input.plan)!.price_usd,
  })
}

export async function handlePolarWebhook(control: ControlPlane, request: Request, now = Date.now()) {
  const secret = process.env.LARES_POLAR_WEBHOOK_SECRET
  if (!secret) throw unconfigured()
  const id = request.headers.get('webhook-id'), stamp = request.headers.get('webhook-timestamp') ?? ''
  const unauthorized = () =>
    new ControlPlaneApiError(401, 'invalid_webhook_signature', 'Webhook authentication failed.')
  if (
    !id || id.length > 200 || !/^\d{1,12}$/.test(stamp) || Math.abs(Math.floor(now / 1000) - Number(stamp)) > 300
  ) throw unauthorized()
  const body = Buffer.from(await request.arrayBuffer())
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret)
  if (!key.length) throw unconfigured()
  const mac = createHmac('sha256', key).update(id + '.' + stamp + '.').update(body).digest()
  const signed = (request.headers.get('webhook-signature') ?? '').split(/\s+/).some((item) => {
    if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(item)) return false
    const sig = Buffer.from(item.slice(3), 'base64')
    return sig.length === mac.length && timingSafeEqual(sig, mac)
  })
  if (!signed) throw unauthorized()
  if (control.store.polarWebhookIds.has(id)) return { received: true, duplicate: true }
  let event
  try {
    event = JSON.parse(body.toString('utf8'))
  } catch {
    throw invalid()
  }
  if (!event || typeof event.type !== 'string') throw invalid()
  if (['order.paid', 'subscription.active', 'subscription.revoked'].includes(event.type)) {
    const d = event.data
    const owner = d?.customer?.external_id ?? d?.metadata?.owner_ref
    if (
      typeof owner !== 'string' || !owner || (d.metadata?.owner_ref && owner !== d.metadata.owner_ref) ||
      typeof d.id !== 'string' || !d.id
    ) throw invalid()
    const subscription = event.type === 'order.paid' ? d.subscription_id : d.id
    const licenseId = subscription ? 'polar_sub_' + subscription : 'polar_order_' + d.id
    const prior = control.store.licenses.get(licenseId)
    if (prior && prior.owner !== owner) throw invalid()
    if (event.type === 'subscription.revoked') {
      if (prior) prior.revoked = true
      // Keep a tombstone even if revoke arrived before the first active event.
      control.store.polarWebhookIds.add('revoked-subscription:' + subscription)
    } else if (!prior?.revoked && !control.store.polarWebhookIds.has('revoked-subscription:' + subscription)) {
      const plan = LICENSE_PLAN_CATALOG.find((p) =>
        p.plan !== 'free' && product(p.plan) && product(p.plan) === (d.product_id ?? d.product?.id)
      )
      if (!plan) throw invalid()
      const recurring = plan.billing_cycle === 'monthly' || plan.billing_cycle === 'annual'
      const expires = recurring ? (d.current_period_end ?? d.subscription?.current_period_end) : null
      // A recurring order alone may omit its term; the matching active subscription carries it.
      if (recurring && !expires && (!subscription || event.type !== 'order.paid')) throw invalid()
      if (
        (!recurring || expires) &&
        (!prior || (recurring && Date.parse(expires) > Date.parse(prior.payload.expires_at ?? '')))
      ) {
        const rows = [...control.store.licenses.values()]
        let foundingSeat: number | undefined
        if (plan.plan === 'pro_lifetime_founding') {
          foundingSeat = rows.find((r) => r.owner === owner && r.payload.founding_seat)?.payload.founding_seat
          if (!foundingSeat) {
            const taken = new Set(rows.map((r) => r.payload.founding_seat))
            for (let n = 1; n <= FOUNDING_MEMBER_SEAT_CAP; n++) {
              if (!taken.has(n)) {
                foundingSeat = n
                break
              }
            }
          }
          if (!foundingSeat) {
            throw new ControlPlaneApiError(
              409,
              'founding_seats_exhausted',
              'All founding seats have been assigned.',
            )
          }
        }
        const signedLicense = issueLicense({
          schema: 'lares.license.v1',
          license_id: licenseId,
          plan: plan.plan,
          tier: LICENSE_PLAN_TIER[plan.plan],
          features: [...LICENSE_PLAN_FEATURES[plan.plan]],
          seat_limit: plan.seat_limit,
          holder_email_masked: '***',
          issued_at: prior?.payload.issued_at ?? d.created_at ?? new Date(now).toISOString(),
          expires_at: expires,
          grace_days: 14,
          founding_seat: foundingSeat,
          polar_order_id: event.type === 'order.paid' ? d.id : undefined,
        })
        installLicense(control, owner, signedLicense, subscription)
      }
      if (event.type === 'order.paid' && !control.store.polarReferralOrders.has(d.id)) {
        const code = d.metadata?.referral_code
        const cents = d.net_amount ?? d.subtotal_amount ?? d.total_amount
        if (
          typeof code === 'string' && /^LARES-[A-F0-9]{8}$/.test(code) && code !== referralCode(owner) &&
          typeof d.currency === 'string' && d.currency.toUpperCase() === 'USD' && Number.isSafeInteger(cents) &&
          cents > 0
        ) {
          control.store.polarReferralOrders.set(d.id, {
            code,
            credit_usd_cents: Math.round(cents * REFERRAL_COMMISSION_RATE),
          })
        }
      }
    }
  }
  control.store.polarWebhookIds.add(id)
  control.store.onMutation()
  return { received: true, duplicate: false }
}
