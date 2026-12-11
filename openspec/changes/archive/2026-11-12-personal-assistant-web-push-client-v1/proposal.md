## Why

Notifications today only fire while a page is open. With the backend Web Push capability (`personal-assistant-web-push-v1`) the installed PWA can notify on a phone with the page closed.

## What Changes

- `push-api.ts (original BFF client)`: HTTP and mock push transport (public key, subscribe, unsubscribe, test).
- `apps/web/public/sw.js`: `push` handler (tag-replaced notification routed through `notificationclick`) and best-effort `pushsubscriptionchange` re-subscribe.
- `apps/web/src/lib/web-push.ts` and the Preferences panel: turning notifications on subscribes via `pushManager` and registers it; turning off unsubscribes and deletes; a "发送测试通知" button; a status line (已开启推送 / 仅页面在后台时提醒 / 浏览器已拒绝).
- The subscription stays in the browser; nothing is written to Web Storage. Mock mode uses the mock transport.

## Impact

- Code: bff-client, `apps/web/public/sw.js`, `lib/web-push.ts`, `pages/system/SystemPanels.tsx`.
- Tests: unit `web-push.test.ts`; e2e `web-push-live.spec.ts`.
- INTEGRATION_PENDING on a real device and a real push service.
