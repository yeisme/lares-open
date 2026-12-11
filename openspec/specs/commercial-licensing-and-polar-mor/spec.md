# commercial-licensing-and-polar-mor Specification

## Purpose

Let an owner pay for commercial capabilities, verify a license offline, retain access to their work, and evaluate a Pack before importing it.

## Requirements

### Requirement: Offline entitlements and access to existing work

The control plane SHALL verify the Ed25519 signature and validate the `lares.license.v1` payload of `lares_lic_v1.<payload>.<sig>` against its trusted issuer public key before granting plan features. `GET /v1/commercial/license` SHALL report owner-scoped effective features, verification, expiry and remaining grace days. Activation uses `POST /v1/commercial/license/activate`. Device lock SHALL block entitlement and branding writes.

#### Scenario: A subscription expires while the owner is offline

- **WHEN** a verified subscription passes its signed expiry and remains within the default 14-day grace period, including the end instant
- **THEN** status is `grace_offline` and paid features remain available. After the grace period the state is `expired` and only Free BYOK features apply. Files, goals, memories, audit history and artifacts remain accessible with `data_preserved_on_expiry: true`.

#### Scenario: An owner activates a modified key or a lifetime grant

- **WHEN** the signature fails, the issuer is unknown or a grant is known to be revoked
- **THEN** that grant confers no paid features. A valid lifetime payload with `expires_at: null` has no scheduled expiry and can be verified without contacting Polar.

### Requirement: Polar merchant-of-record checkout and signed event processing

Checkout SHALL resolve the paid plan to its Polar.sh product. Fulfillment SHALL bind a verified event to the owner and order. Verify the Standard Webhooks HMAC over the ID, timestamp and exact raw body, enforce a 300-second window and persist processed IDs across restarts.

#### Scenario: A customer returns from checkout before payment confirmation

- **WHEN** the owner requests `POST /v1/commercial/checkout` and returns from the resulting checkout URL
- **THEN** the `lares.polar_checkout_intent.v1` carries the price in USD and expiry. The owner can read the current license status. Fulfillment waits for a verified `order.paid` or `subscription.active` event. Missing checkout configuration yields `polar_unconfigured`. An unavailable issuer yields `license_issuer_unconfigured` when issuance is required.

#### Scenario: A webhook is forged, stale, duplicated or revoked

- **WHEN** `POST /v1/webhooks/polar` receives an invalid signature or a timestamp outside the window
- **THEN** it rejects the event before changing the entitlement. Concurrent or later valid deliveries of the same `webhook-id` apply at most once, including after restart. A verified `subscription.revoked` removes the affected paid grant while preserving the workspace.

### Requirement: Founding seats, referral credit and brand permissions

The issuer SHALL cap confirmed Founding Member allocations at 200 globally, expose the remaining count and attribute an eligible referred order once to the referral profile (default rate 30%). The server SHALL authorize custom branding by the effective `whitelabel_branding` feature and distinguish it from `clean_brand_shares`.

#### Scenario: Two paid orders contend for the final Founding seat

- **WHEN** only seat 200 remains and two distinct orders arrive
- **THEN** at most one receives that seat. The other is reported for order reconciliation without issuing seat 201. Duplicate events for one order cannot create another grant, consume a seat or accrue a second referral credit.

#### Scenario: An owner changes a share footer

- **WHEN** an unlocked Founding or Agency owner saves a custom app name with `PATCH /v1/commercial/whitelabel`
- **THEN** eligible new shares can use that brand. Free shares show Powered by Lares. Clean-share entitlement permits removal of the footer according to the owner's setting. A Pro Monthly or Studio grant alone cannot set a custom brand.

### Requirement: Per-owner, per-Pack dry runs

All seven official Packs SHALL offer a side-effect-free preview of a sample deliverable through `POST /v1/packs/:pack_id/trial`. The control plane SHALL persist the receipt and usage counter for the owner and Pack. A Free owner gets three trials per Pack. The `pro_packs_unlimited` feature lifts that limit.

#### Scenario: The last two requests arrive with one free trial remaining

- **WHEN** the owner has already used two trials on this Pack
- **THEN** at most one further trial succeeds. It returns `dry_run: true`, the sample Markdown, usage and estimated weekly hours. A fourth trial returns `403 pack_trial_limit_reached`. `GET /v1/packs/:pack_id/trial` can reconcile the count and last receipt. Trials create no Bot, Goal or Routine, and never import a Pack or dispatch work.
