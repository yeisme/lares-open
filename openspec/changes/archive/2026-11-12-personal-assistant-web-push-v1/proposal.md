## Why

The PWA only notifies while a page is open. A phone with the app installed needs notifications when the page is closed, without a third-party push vendor account or new dependency.

## What Changes

- Add self-hosted Web Push: VAPID key pair (P-256) generated on first start and persisted; `PA_VAPID_PUBLIC_KEY` / `PA_VAPID_PRIVATE_KEY` / `PA_VAPID_SUBJECT` override.
- Add `GET /v1/push/public-key`, `POST|DELETE /v1/push/subscriptions`, `POST /v1/push/test`, owner-scoped; subscriptions bind to the auth device in session mode and are deleted when the device is revoked.
- Implement RFC 8291 / RFC 8188 (aes128gcm) and RFC 8292 (ES256 JWT) with `node:crypto` only.
- Sender subscribes to store events (bot chat replies, `approval.created`, run completed/failed) and posts privacy-safe payloads (no message content). 404/410 deletes the subscription; 30 s per-tag rate limit; inactive unless `PA_PUSH_ENABLED=1` or a subscription exists.

## Impact

- Code: `src/push/*`, `src/core.ts` (route and listener hook), `src/auth/routes.ts` (revoke cleanup), `src/main.ts`.
- Tables: `push_vapid_keys`, `push_subscriptions` (`CREATE TABLE IF NOT EXISTS`).
- No new dependency. Client: `personal-assistant-web-push-client-v1`.
