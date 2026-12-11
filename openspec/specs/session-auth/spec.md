# session-auth Specification

## Purpose
Define the behavioral contract and invariants for session auth in Lares, covering Session auth mode; Public session probe; One-time bootstrap; Device pairing.
## Requirements
### Requirement: Session auth mode
`PA_AUTH_MODE=session` SHALL be a valid mode and `authReadiness()` SHALL report it ready, including in production. In this mode every non-public request SHALL require a device token and a missing or invalid token SHALL return 401 `authentication_required`. Tokens SHALL be `pat_` plus 32 random bytes base64url and only their SHA-256 hash SHALL be stored.

#### Scenario: Missing token
- **WHEN** a request without a token calls `GET /v1/goals` in session mode
- **THEN** the response SHALL be 401 `authentication_required`

#### Scenario: Dev owner unchanged
- **WHEN** the mode is `dev_owner` and `X-User-Ref` is sent
- **THEN** resolution SHALL behave as before

### Requirement: Public session probe
`GET /v1/auth/session` SHALL be public and return `{ mode, authenticated, owner_ref?, device?, bootstrap_available }`. In `dev_owner` and `proxy` it SHALL report `authenticated` only when existing resolution succeeds and `bootstrap_available` false.

#### Scenario: Fresh install
- **WHEN** no owner exists in session mode
- **THEN** `authenticated` SHALL be false and `bootstrap_available` SHALL be true

### Requirement: One-time bootstrap
`POST /v1/auth/bootstrap` with `{ device_name, setup_code? }` SHALL create the owner and first device (201 `{ token, owner_ref, device }`) only in session mode, only while no owner exists, and only from loopback (without forwarding headers) or with the correct setup code. The server SHALL print `PA setup code: XXXX-XXXX` at startup while no owner exists (or use `PA_SETUP_CODE`). Afterwards it SHALL return 409 `already_bootstrapped`.

#### Scenario: Remote with setup code
- **WHEN** a non-loopback request supplies the correct setup code
- **THEN** the response SHALL be 201 and the setup code SHALL stop working

#### Scenario: Second bootstrap
- **WHEN** an owner already exists
- **THEN** the response SHALL be 409 `already_bootstrapped`

### Requirement: Device pairing
An authenticated `POST /v1/auth/pairing-codes` SHALL return 201 `{ code, expires_at }` with an 8 character code from an unambiguous alphabet, a 5 minute TTL, single use, and at most 5 live codes per owner (else 429). `POST /v1/auth/pair` with `{ code, device_name }` SHALL return 201 `{ token, owner_ref, device }` or 401 `pairing_code_invalid` for wrong, expired or used codes. Pair and bootstrap SHALL be limited to 10 attempts per minute per client IP (429 `rate_limited`).

#### Scenario: Single use
- **WHEN** a code is used twice
- **THEN** the second use SHALL return 401 `pairing_code_invalid`

#### Scenario: Rate limit
- **WHEN** an IP makes 11 pair attempts in a minute
- **THEN** the eleventh SHALL return 429

### Requirement: Device management
Authenticated `GET /v1/auth/devices` SHALL return `{ devices }` with `{ device_id, name, created_at, last_seen_at, current }`. `DELETE /v1/auth/devices/:device_id` SHALL return 204 and invalidate that token; revoking the current device is sign-out. `last_seen_at` SHALL update at most once per minute.

#### Scenario: Revoke
- **WHEN** a device is revoked
- **THEN** its token SHALL return 401 afterwards

### Requirement: Token transport scoping
`Authorization: Bearer` SHALL be accepted on all requests. `?access_token=` SHALL be accepted only for GET `/v1/ui/events` and GET `/v1/artifacts/:id/content`. CORS preflight SHALL allow the Authorization header.

#### Scenario: Query token on POST
- **WHEN** `?access_token=` is sent on a POST
- **THEN** the response SHALL be 401

