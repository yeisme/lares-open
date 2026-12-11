# web-push Specification

## Purpose
Define the behavioral contract and invariants for web push in Lares, covering Encryption and VAPID; VAPID keys; Subscription routes; Event delivery.
## Requirements
### Requirement: Encryption and VAPID
The service SHALL encrypt payloads per RFC 8291 using aes128gcm (RFC 8188) and authenticate to the push service with an RFC 8292 ES256 VAPID JWT, using only WebCrypto/node:crypto. The implementation SHALL reproduce the RFC 8291 Appendix A vector.

#### Scenario: Appendix A vector
- **WHEN** the Appendix A inputs (plaintext, keys, salt, auth secret) are encrypted
- **THEN** the 86-octet header and ciphertext SHALL equal the published values

### Requirement: VAPID keys
A P-256 key pair SHALL be generated on first use and persisted (memory-only under `PA_PERSISTENCE=memory`). `PA_VAPID_PUBLIC_KEY` and `PA_VAPID_PRIVATE_KEY` SHALL override it and `PA_VAPID_SUBJECT` SHALL default to `mailto:owner@localhost`. The private key SHALL never be logged or returned.

#### Scenario: Restart
- **WHEN** the service restarts with durable persistence
- **THEN** `GET /v1/push/public-key` SHALL return the same key

### Requirement: Subscription routes
`GET /v1/push/public-key`, `POST/DELETE /v1/push/subscriptions`, and `POST /v1/push/test` SHALL be owner-scoped. Subscriptions SHALL be idempotent by endpoint, reject non-HTTPS URLs (except loopback HTTP under `NODE_ENV=test` or `PA_PUSH_ALLOW_LOOPBACK_ENDPOINT=1`), enforce a cap of 10 per owner (429 `push_subscription_limit`), and bind to the active session device so revocation or logout deletes them.

#### Scenario: Revoked device
- **WHEN** a device with a subscription is revoked
- **THEN** its subscriptions SHALL be deleted

### Requirement: Event delivery
For bot/agent chat replies, `approval.created`, and run completed/failed, the sender SHALL post an encrypted `{title, body, url, tag}` with TTL and Urgency. Payloads SHALL contain no message content. HTTP 404/410 SHALL delete the subscription; other failures SHALL log the status code only. At most one push per owner and tag per 30 s SHALL be sent. The sender SHALL be inactive unless `PA_PUSH_ENABLED=1` or a subscription exists.

#### Scenario: Gone endpoint
- **WHEN** the push service answers 410
- **THEN** the subscription SHALL be removed

