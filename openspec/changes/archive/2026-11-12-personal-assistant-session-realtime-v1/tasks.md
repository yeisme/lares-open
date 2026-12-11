## 1. Session sign-in

- [x] 1.1 `auth-api.ts` HTTP and mock transports with cookie transport and code normalisation
- [x] 1.2 `AuthGate` sign-in screen (setup / pairing tabs, `?pair=` prefill and cleanup, axe-clean)
- [x] 1.3 Login devices panel (pairing code with countdown and link, remove device, sign out this device)
- [x] 1.4 `setDevUserRef` replaces the hard-coded `yeisme` in the header, artifact URL and EventSource
- [x] 1.4a Pairing QR code (`qrcode-generator`, lazy, dark-on-light in both themes) plus a warning when the page is opened on a loopback host; the live e2e screenshot decodes back to the exact link
- [x] 1.5 Backend `sameOrigin` trusts `Sec-Fetch-Site`; session test covers the proxied case

## 2. Realtime

- [x] 2.1 `social-live.ts` relay plus `useSocialLive` / `useSocialChanged` with 250 ms coalescing
- [x] 2.2 Stage refetch on space changes; poll 60 s while live, 8 s offline
- [x] 2.3 Group chat refetch on group changes
- [x] 2.4 Space list refetch on `space` changes

## 3. Cues and router notes

- [x] 3.1 `event-cues.ts` maps reply, approval and run results to sounds and background notifications, masked when locked
- [x] 3.2 Router-pick line and budget-blocked chip on group messages; `auto` orchestration label
- [x] 3.3 `parseGroupMessageNotes` / `parseSpaceBudget` contracts and `getSpaceBudget` (HTTP and mock)

## 4. Verification

- [x] 4.1 Unit: `event-cues.test.ts`, `social-realtime-auth.test.tsx`
- [x] 4.2 Live e2e `session-auth-live.spec.ts`: bootstrap, HttpOnly cookie, no token in Web Storage, pair a second context, single-use code, stage refetch under 5 s without polling, revoke, sign out
- [x] 4.3 Space budget view in the UI: `BudgetLine` in group orchestration shows the pool and each bot; unknown numbers render 未知 (e2e G3)
