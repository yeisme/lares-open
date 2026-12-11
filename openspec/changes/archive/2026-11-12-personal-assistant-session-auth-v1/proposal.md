## Why

The product can only be reached through a trusted reverse proxy (`proxy`) or an insecure development header (`dev_owner`). A single owner using desktop, phone and browser needs real authentication without extra infrastructure.

## What Changes

- Add `PA_AUTH_MODE=session`: per-device bearer tokens (`pat_` + 32 random bytes, only the SHA-256 hash is stored).
- Add `/v1/auth/*`: session probe, one-time bootstrap (loopback or setup code), pairing codes, pairing, device list and revoke.
- Allow `Authorization` in CORS; accept `?access_token=` only on GET `/v1/ui/events` and artifact content.
- Persist owners, devices and pairing codes in `auth_owners`, `auth_devices`, `auth_pairing_codes` (memory-first, write-through).
- `dev_owner` and `proxy` remain unchanged.

## Impact

- Code: `src/auth/*`, `src/http/auth.ts`, `src/core.ts` (dispatch hook, CORS), `src/main.ts`.
- Client contract: `GET /v1/auth/session` drives the web sign-in flow.
