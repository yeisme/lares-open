## 1. Crypto
- [x] 1.1 RFC 8291 aes128gcm encryption and RFC 8292 VAPID JWT with node:crypto
- [x] 1.2 RFC 8291 Appendix A vector test

## 2. State and routes
- [x] 2.1 VAPID key persistence, env override, memory-only under `PA_PERSISTENCE=memory`
- [x] 2.2 Subscription store (idempotent by endpoint, cap 10, device binding, revoke cleanup)
- [x] 2.3 `/v1/push/*` routes, owner scoped

## 3. Sender
- [x] 3.1 Event listener, privacy-safe payloads, TTL/Urgency/Topic headers
- [x] 3.2 404/410 cleanup, status-code-only logs, 30 s per-tag rate limit, disabled gate

## 4. Verification
- [x] 4.1 `tests/push/*.test.ts` using a local fake endpoint that decrypts; no real push service
- [x] 4.2 `bun test` and `bunx tsc --noEmit`
