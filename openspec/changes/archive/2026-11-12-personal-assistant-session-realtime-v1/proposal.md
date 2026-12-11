## Why

The backend now has device sessions (`personal-assistant-session-auth-v1`) and pushes `social.changed` over `/v1/ui/events` (`personal-assistant-social-realtime-router-v3`). The web client still trusted a hard-coded `user_ref=yeisme`, polled the stage every 8 seconds, and showed nothing about who the router picked or when a Bot ran out of budget.

## What Changes

- **Sign-in**: `AuthGate` asks `/v1/auth/session` first. In `session` mode without a session it shows a sign-in screen with two tabs, first-time setup (optional setup code) and pairing code. A `?pair=CODE` link pre-fills the code and is removed from the URL after sign-in. `dev_owner` mode and mock mode pass straight through.
- **Cookie only**: browser sign-in sends `transport: 'cookie'`; the session lives in the HttpOnly SameSite=Strict `pa_session` cookie. No token ever reaches JavaScript or Web Storage.
- **Login devices**: the system page gets a "登录设备" panel. It makes a 5-minute pairing code with an "open on phone" link, lists devices, and lets you remove another device or sign this one out. The pairing link is also shown as a QR code (dark modules on a light ground in both themes). When the page itself was opened on a loopback host, a warning says a phone cannot reach that address.
- **Dev user**: `setDevUserRef` (validated `[A-Za-z0-9_.-]{1,64}`, default `yeisme`, from `VITE_PA_DEV_USER_REF`) replaces the hard-coded header and EventSource value.
- **Realtime**: `social-live.ts` relays `social.changed` refs from the workbench event stream. The stage refetches on matching space changes and polls only every 60 seconds while live (8 seconds offline). Group chat refetches on matching group changes. The space list refetches on `space` changes. Bursts within 250 ms are merged.
- **Event cues**: replies, approvals and run results play the opt-in sounds and send a background notification. When the screen is locked the notification body is masked. A finished run never claims a goal is done.
- **Router notes**: group messages show whether a rule or the small model picked the speaker, and a warning chip when a Bot's daily budget blocked it. The orchestration mode list includes `auto`. `getSpaceBudget` keeps unknown numbers as `null`.
- **Backend tweak**: `sameOrigin` trusts `Sec-Fetch-Site` when present, so cookie writes through the Vite proxy (which rewrites Host) are not refused. Cross-site requests are still refused.

## Impact

- No new localStorage keys. Mock mode is unchanged.
- New live e2e `tests/e2e/session-auth-live.spec.ts` starts its own backend on port 28979 with `PA_AUTH_MODE=session` and `PA_PERSISTENCE=memory`.
