# Lares MyGo Desktop Host

This directory contains the CGO-free MyGo v0.6.3 host for Lares (formerly Personal Assistant; the app name and user-data directory keep the old name so existing installs find their data). `build.mjs --prepare` stages `apps/web/dist` into the embedded `renderer/` tree when available; the tracked `renderer/index.html` keeps standalone Go tests and builds valid.

The host serves the renderer with a restrictive CSP, proxies only same-origin `/v1/*` and `/api/v1/*` requests to the managed loopback control plane, and refuses redirects at the browser transport layer. The local bridge returns opaque `pa-local://file/<id>` references and authenticated loopback URLs; host filesystem paths never cross the WebView boundary. Lock-screen state fail-closes private file reads and screen capture with HTTP 423 semantics.

## Server choice (first run)

The proxy target is switchable at runtime. `server.json` in the userData directory stores `{"mode":"local"|"remote","origin":"https://…"}`; `local` means the managed loopback daemon origin (default `http://127.0.0.1:4319`). Precedence: the `PA_API_ORIGIN` env wins and locks the choice (the UI hides the change entry). Remote origins must be `https://` without credentials, path or query; plain `http://` is accepted for loopback only.

Bound methods on `NativeAssistant` (both gated by the trusted-page check; the page calls `globalThis.mygo.call("NativeAssistant.GetServerChoice")`):

- `GetServerChoice()` returns `{configured, mode, origin, locked}`.
- `SetServerChoice(mode, origin)` validates, probes `GET <origin>/v1/auth/session` (4s timeout, redirects refused) for remote, then persists and switches the proxy. Failures reject with the stable code as the message: `invalid_origin`, `unreachable`, `not_personal_assistant` (also `locked`, `forbidden`).

The web app shows a first-run page before the sign-in gate while `configured` is false, and System > devices offers "更换服务器" when not locked. Browsers never see this: without `globalThis.mygo` nothing changes.

Verification:

```sh
CGO_ENABLED=0 go test -v ./...
CGO_ENABLED=0 go build -o ./build/pa-desktop-check . && rm -f ./build/pa-desktop-check
```
