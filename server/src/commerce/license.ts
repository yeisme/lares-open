import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  KeyObject,
  sign,
  verify,
} from 'node:crypto'
import {
  FOUNDING_MEMBER_SEAT_CAP,
  LICENSE_PLAN_FEATURES,
  LICENSE_PLAN_TIER,
  type LicensePayload,
  LicensePayloadSchema,
  type LicenseState,
  LicenseStatusSchema,
  WhiteLabelBrandSchema,
  WhiteLabelBrandUpdateSchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { assertDecisionWrite } from '../decisions/mutation.js'

export interface OwnerLicense {
  owner: string
  key: string
  payload: LicensePayload
  active: boolean
  revoked: boolean
  subscription?: string
}

export function generateLicenseKeyPair() {
  return generateKeyPairSync('ed25519')
}

function keyMaterial(value: string) {
  if (value.trimStart().startsWith('-----BEGIN')) return value.trim().replaceAll('\\n', '\n')
  const bytes = Buffer.from(value.trim(), 'base64')
  return bytes.toString('ascii', 0, 10) === '-----BEGIN' ? bytes.toString('utf8') : bytes
}

function signingKey(value?: string | KeyObject) {
  try {
    const material = typeof value === 'string' ? keyMaterial(value) : value
    const key = Buffer.isBuffer(material)
      ? createPrivateKey({ key: material, format: 'der', type: 'pkcs8' })
      : typeof material === 'string'
      ? createPrivateKey(material)
      : material
    if (key?.asymmetricKeyType === 'ed25519' && key.type === 'private') return key
  } catch { /* Missing or invalid issuer configuration. */ }
  throw new ControlPlaneApiError(501, 'license_issuer_unconfigured', 'Configure an Ed25519 license signing key.')
}

function verificationKey(value?: string | KeyObject) {
  try {
    const material = typeof value === 'string' ? keyMaterial(value) : value
    const key = Buffer.isBuffer(material)
      ? createPublicKey({ key: material, format: 'der', type: 'spki' })
      : typeof material === 'string'
      ? createPublicKey(material)
      : material ?? createPublicKey(signingKey(process.env.LARES_LICENSE_PRIVATE_KEY))
    if (key.type === 'public' && key.asymmetricKeyType === 'ed25519') return key
  } catch { /* Fail closed when no trusted verifier is available. */ }
  throw new ControlPlaneApiError(
    501,
    'license_verifier_unconfigured',
    'Configure the trusted Ed25519 verification key.',
  )
}

function validatePayload(raw: unknown): LicensePayload {
  const result = LicensePayloadSchema.safeParse(raw)
  if (result.success) {
    const p = result.data
    if (
      Number.isFinite(Date.parse(p.issued_at)) &&
      (p.expires_at === null || Date.parse(p.expires_at) >= Date.parse(p.issued_at)) &&
      p.tier === LICENSE_PLAN_TIER[p.plan] && p.features.every((f) => LICENSE_PLAN_FEATURES[p.plan].includes(f))
    ) return p
  }
  throw new ControlPlaneApiError(400, 'invalid_license', 'Invalid license payload.')
}

export function issueLicense(
  payload: LicensePayload,
  privateKey: string | KeyObject | undefined = process.env.LARES_LICENSE_PRIVATE_KEY,
) {
  const bytes = Buffer.from(canonicalJson(validatePayload(payload)))
  return [
    'lares_lic_v1',
    bytes.toString('base64url'),
    sign(null, bytes, signingKey(privateKey)).toString('base64url'),
  ].join('.')
}

export function verifyLicense(
  key: string,
  publicKey: string | KeyObject | undefined = process.env.LARES_LICENSE_PUBLIC_KEY,
): LicensePayload {
  const trusted = verificationKey(publicKey)
  const parts = /^lares_lic_v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{86})$/.exec(key)
  if (parts && key.length <= 4096) {
    const bytes = Buffer.from(parts[1]!, 'base64url'), sig = Buffer.from(parts[2]!, 'base64url')
    if (
      bytes.toString('base64url') === parts[1] && sig.toString('base64url') === parts[2] &&
      verify(null, bytes, trusted, sig)
    ) {
      try {
        const raw: unknown = JSON.parse(bytes.toString('utf8'))
        if (canonicalJson(raw) === bytes.toString('utf8')) return validatePayload(raw)
      } catch { /* Reject malformed signed payloads as invalid licenses. */ }
    }
  }
  throw new ControlPlaneApiError(400, 'invalid_license', 'License signature or payload is invalid.')
}

export const referralCode = (owner: string) =>
  'LARES-' + createHash('sha256').update(owner).digest('hex').slice(0, 8).toUpperCase()

export function licenseStatus(control: ControlPlane, owner: string, now = Date.now()) {
  const records = [...control.store.licenses.values()]
  const current = records.find((r) => r.owner === owner && r.active)
  let state: LicenseState = 'unconfigured', remaining = 0
  let payload: LicensePayload | undefined
  if (current?.revoked) state = 'revoked'
  else if (current) {
    try {
      payload = verifyLicense(current.key)
      const expiry = payload.expires_at === null ? Infinity : Date.parse(payload.expires_at)
      const end = expiry + payload.grace_days * 86_400_000
      state = now < Date.parse(payload.issued_at)
        ? 'invalid'
        : now <= expiry
        ? 'active'
        : now <= end
        ? 'grace_offline'
        : 'expired'
      if (state === 'grace_offline') remaining = Math.ceil((end - now) / 86_400_000)
    } catch {
      state = 'invalid'
    }
  }
  const effective = state === 'active' || state === 'grace_offline' ? payload : undefined
  const plan = effective?.plan ?? 'free'
  const code = referralCode(owner)
  const referrals = [...control.store.polarReferralOrders.values()].filter((row) => row.code === code)
  const savedBrand = control.store.whitelabelBrands.get(owner)
  const features = effective?.features ?? LICENSE_PLAN_FEATURES.free
  return LicenseStatusSchema.parse({
    schema: 'lares.license_status.v1',
    owner_ref: owner,
    plan,
    tier: LICENSE_PLAN_TIER[plan],
    state,
    effective_features: features,
    license_id: payload?.license_id,
    holder_email_masked: payload?.holder_email_masked,
    issued_at: payload?.issued_at,
    expires_at: payload?.expires_at,
    seat_limit: effective?.seat_limit,
    grace_days: payload?.grace_days,
    grace_days_remaining: remaining,
    offline_verified: !!payload,
    founding_seat: effective?.founding_seat,
    founding_seats_remaining: FOUNDING_MEMBER_SEAT_CAP -
      new Set(records.flatMap((r) => r.payload.founding_seat ?? [])).size,
    polar_configured: !!process.env.LARES_POLAR_ACCESS_TOKEN &&
      Object.keys(LICENSE_PLAN_TIER).some((plan) => !!process.env['LARES_POLAR_PRODUCT_' + plan.toUpperCase()]),
    referral: {
      schema: 'lares.referral_profile.v1',
      code,
      share_url: '/#/bots?ref=' + code,
      referred_count: referrals.length,
      earned_credit_usd: referrals.reduce((sum, r) => sum + r.credit_usd_cents, 0) / 100,
    },
    whitelabel: features.includes('whitelabel_branding') ? savedBrand ?? defaultBrand() : {
      ...defaultBrand(),
      hide_powered_by: features.includes('clean_brand_shares') && !!savedBrand?.hide_powered_by,
    },
    updated_at: new Date(now).toISOString(),
  })
}

const defaultBrand = () => WhiteLabelBrandSchema.parse({ schema: 'lares.whitelabel_brand.v1' })

export function installLicense(control: ControlPlane, owner: string, key: string, subscription?: string) {
  const payload = verifyLicense(key)
  const records = control.store.licenses
  const prior = records.get(payload.license_id)
  if (prior && (prior.owner !== owner || prior.revoked)) {
    throw new ControlPlaneApiError(409, 'license_unavailable', 'This license cannot be activated.')
  }
  if (Date.parse(payload.issued_at) > Date.now()) {
    throw new ControlPlaneApiError(400, 'invalid_license', 'License has not started.')
  }
  for (const row of records.values()) {
    if (payload.founding_seat && row.payload.founding_seat === payload.founding_seat && row.owner !== owner) {
      throw new ControlPlaneApiError(409, 'founding_seat_taken', 'This founding seat is already assigned.')
    }
  }
  for (const row of records.values()) if (row.owner === owner) row.active = false
  records.set(payload.license_id, {
    owner,
    key,
    payload,
    subscription: subscription ?? prior?.subscription,
    active: true,
    revoked: false,
  })
  control.store.onMutation()
  return licenseStatus(control, owner)
}

export function activateLicense(control: ControlPlane, owner: string, key: string) {
  assertDecisionWrite(control, owner)
  return installLicense(control, owner, key)
}

export function revokeLicense(control: ControlPlane, owner: string) {
  assertDecisionWrite(control, owner)
  for (const row of control.store.licenses.values()) if (row.owner === owner && row.active) row.revoked = true
  control.store.onMutation()
  return licenseStatus(control, owner)
}

export function updateBrand(control: ControlPlane, owner: string, raw: unknown) {
  assertDecisionWrite(control, owner)
  const status = licenseStatus(control, owner)
  if (!status.effective_features.includes('whitelabel_branding')) {
    throw new ControlPlaneApiError(403, 'whitelabel_feature_required', 'White-label branding requires a license.')
  }
  const brand = WhiteLabelBrandSchema.parse({
    ...status.whitelabel,
    ...WhiteLabelBrandUpdateSchema.parse(raw),
    updated_at: new Date().toISOString(),
  })
  control.store.whitelabelBrands.set(owner, brand)
  control.store.onMutation()
  return licenseStatus(control, owner)
}
