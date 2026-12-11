status: draft
owner: agent/lares
updated: 2026-12-09
openspec: openspec/changes/lares-commercial-growth-launch-v1

# Pricing, packaging and offline issuance

## What the license buys

The self-hosted track uses the owner's provider keys or local model and bills the workspace license separately from inference. The managed-cloud track can meter provider usage through credits. The frozen catalog defines priority cloud credit *access* for Studio and Agency. It sets no credit price, included dollar balance or unlimited inference allowance. All prices below are USD. [Catalog and entitlements](../../packages/contracts/src/commercial-growth.ts)

| Plan | Price | Seats | Effective rights |
| --- | --- | ---: | --- |
| Free BYOK (`free`) | $0 | 1 | Local BYOK core, three dry runs per official Pack, Lares-branded shares. |
| Pro (`pro_monthly`) | $19/month | 1 | Unlimited Pack trials, extended multi-machine fleet and clean-brand shares. |
| Founding 200 (`pro_lifetime_founding`) | $149 once, lifetime | 1 | Pro rights plus custom branding. At most 200 numbered Founding seats. |
| Studio (`studio_team`) | $49/month | 5 | Pro rights plus shared approvals and priority cloud credits. |
| White-Label Agency (`whitelabel_agency`) | $999 once, lifetime | 20 | Studio rights plus a custom app name, tagline and branding. |

The default referral rate is 30%. Pass the referring owner's code to checkout. Reconcile a qualifying paid order to the referral ledger once before quoting earned credit. Display the remaining Founding seats from confirmed allocations. A Pack trial produces a sample and consumes one trial for that owner/Pack pair. Installing the Pack is a separate confirmed operation.

## Configure Polar.sh as merchant of record

These instructions target the integrated commercial backend. Begin in a Polar sandbox organization. Create four USD products with the exact prices and billing intervals above. Free requires no Polar product. Supply the IDs from the same organization and environment as the access token.

| Control-plane environment variable | Source and purpose |
| --- | --- |
| `LARES_POLAR_SANDBOX` | Set to `1` for the sandbox API. Use the production environment and its separate products, token and endpoint secret only when ready to sell. |
| `LARES_POLAR_PRODUCT_PRO_MONTHLY` | Product ID for the $19 monthly subscription. |
| `LARES_POLAR_PRODUCT_PRO_LIFETIME_FOUNDING` | Product ID for the $149 one-time purchase. Track the 200-seat inventory on the issuer. |
| `LARES_POLAR_PRODUCT_STUDIO_TEAM` | Product ID for the $49 monthly subscription. |
| `LARES_POLAR_PRODUCT_WHITELABEL_AGENCY` | Product ID for the $999 one-time purchase. |
| `LARES_POLAR_ACCESS_TOKEN` | Organization access token authorized to create checkouts. Inject from the server's secret store. |
| `LARES_POLAR_WEBHOOK_SECRET` | Signing secret for this environment's Polar webhook endpoint. Preserve its supplied representation. |
| `LARES_LICENSE_PRIVATE_KEY` | Issuer's Ed25519 private PEM, available only to the issuing process. |
| `LARES_LICENSE_PUBLIC_KEY` | Corresponding trusted public PEM on verifying installations. |

1. Register the issuer's public HTTPS endpoint at `/v1/webhooks/polar` in Polar. Subscribe to `order.paid`, `subscription.active` and `subscription.revoked`. Configure the ingress to preserve the exact body bytes plus `webhook-id`, `webhook-timestamp` and `webhook-signature`. Keep the receiver clock synchronized. [Polar webhook docs](https://polar.sh/docs/integrate/webhooks/endpoints) · [Standard Webhooks](https://www.standardwebhooks.com/)
2. Reload the control-plane environment. On the integrated version, inspect `pa license status --json` and `polar_configured`. Test each plan mapping individually. An authenticated `POST /v1/commercial/checkout` with `{"plan":"pro_monthly"}` should return the selected plan, price, expiry and a Polar sandbox checkout URL. The optional `referral_code` is carried with the checkout.
3. Complete one **sandbox** purchase. Inspect the verified event, matched owner, product, term and resulting license ID. The handler verifies an HMAC using SHA-256 over the ID, dot, timestamp, dot and raw body against a `v1,<base64>` signature. It rejects timestamps more than 300 seconds away. A valid redelivery of the same event ID must leave entitlement, seat and referral count unchanged, including after restart.
4. Exercise subscription revocation and reconnect the installation to reconcile status. If checkout or fulfillment is uncertain, retrieve the original order and license before issuing anything else. A missing token or selected plan mapping yields `501 polar_unconfigured`. Missing signing capability yields `license_issuer_unconfigured`. Keep Free BYOK and offline activation with a trusted public key available.

## Generate and distribute an Ed25519 keypair

Run the following on a trusted issuer host with Node.js. Use a new protected directory in the issuer's private storage and capture its path for the next step. The command writes PKCS#8 private and SPKI public PEM files with exclusive creation. It prints only the directory path. Back up the private key in the issuer's secret store and distribute only the public PEM to offline installations.

```sh
umask 077
export issuer_dir="$(mktemp -d "${HOME}/lares-issuer.XXXXXXXX")"
node --input-type=module <<'JS'
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.env.issuer_dir
const pair = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
writeFileSync(join(dir, 'private.pem'), pair.privateKey, { mode: 0o600, flag: 'wx' })
writeFileSync(join(dir, 'public.pem'), pair.publicKey, { mode: 0o644, flag: 'wx' })
console.log(dir)
JS
```

Pin the public key through the deployment's trusted configuration channel. The recipient can activate an already signed key while disconnected. A newly revoked subscription reaches a disconnected installation when it reconciles with the issuer. Plan key rotation so deployed verifiers trust the replacement when replacement licenses are delivered.

## Issue and verify an offline license

1. Reconcile the paid order or approved offline grant with the issuing ledger. Reuse its license ID for recovery. Reserve a Founding seat in that ledger before signing a Founding grant. The signing helper alone cannot allocate seats, mark an order paid or credit a referral.
2. On the integrated issuer checkout, prepare `grant.json` inside the protected directory above. Use schema `lares.license.v1`, the recorded `license_id`, catalog `plan`, matching `tier`, `seat_limit` and `features`, a masked holder email, UTC `issued_at`, and `grace_days: 14`. Use the paid-through timestamp for `expires_at` on a subscription and `null` for lifetime. Include the actual `polar_order_id` and allocated `founding_seat` where applicable. [Payload and example fields](../../packages/contracts/src/__tests__/commercial-growth.test.ts)
3. From the integrated repository root, sign and verify using the release's own canonical serializer. This command writes the activation key once to `license.txt` in private storage. A mismatched public key fails verification before the file is created.

```sh
bun -e '
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { issueLicense, verifyLicense } from "./server/src/commerce/license.ts"

const dir = process.env.issuer_dir
if (!dir) throw new Error("Set issuer_dir to the protected issuer directory")
const read = name => readFileSync(join(dir, name), "utf8")
const grant = JSON.parse(read("grant.json"))
const license = issueLicense(grant, read("private.pem"))
const verified = verifyLicense(license, read("public.pem"))
writeFileSync(join(dir, "license.txt"), license, { mode: 0o600, flag: "wx" })
console.log("Verified", verified.license_id, verified.plan, verified.expires_at)
'
```

4. Deliver the key privately to its intended holder. The format is `lares_lic_v1.<base64url(canonical JSON)>.<base64url(Ed25519 signature)>`. The signature covers the canonical payload bytes. The payload is readable. Keep raw customer details out of it. Retain the order-to-license reference and masked fulfillment receipt.
5. On the installation with the pinned public key, disconnect external networking, paste the key in System → License and activate. In `pa license status --json` verify `offline_verified`, plan, seat limit, features and expiry. During the 14 days after expiry, `grace_offline` retains the paid features. After grace, `expired` falls back to Free with `data_preserved_on_expiry: true`. A signature mismatch grants no paid rights. [Operator guide](../USER_GUIDE_UPGRADE.md) · [Licensing specification](../../openspec/specs/commercial-licensing-and-polar-mor/spec.md)
