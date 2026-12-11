## Why

The MyGo desktop host proxies `/v1/*` and `/api/v1/*` to a fixed loopback origin, and the web app never calls a native binding. A freshly installed desktop app therefore cannot choose between running on this computer and connecting to the user's own server.

## What Changes

- `desktop/server.go`: persisted `server.json` in userData (`{"mode":"local"|"remote","origin":"https://…"}`), a runtime-switchable proxy target, and bound methods `GetServerChoice` / `SetServerChoice` gated by `allowedContext`. Remote origins are probed (`GET <origin>/v1/auth/session`, short timeout, redirects refused) before being saved. `PA_API_ORIGIN` wins and locks the choice.
- `apps/web/src/lib/desktop-host.ts`: detects the MyGo bridge (`globalThis.mygo.call("NativeAssistant.<Method>", ...)`) and wraps the two calls; returns "not desktop" in a normal browser.
- `apps/web/src/auth/DesktopFirstRun.tsx`: first-run page shown before the sign-in gate on the desktop host when nothing is configured ("在这台电脑上运行" / "连接我的服务器"), then hands off to the existing auth flow.
- `apps/web/src/auth/DesktopServerSection.tsx`: "更换服务器" entry in System > devices, desktop only and hidden when locked.

## Impact

- Code: `client/personal-assistant/desktop`, `apps/web/src/lib`, `apps/web/src/auth`, `pages/system/SystemPage.tsx`, `App.tsx`.
- Tests: Go `server_test.go`; unit `desktop-first-run.test.tsx`.
- INTEGRATION_PENDING: not exercised in a real MyGo WebView or against a deployed server.
