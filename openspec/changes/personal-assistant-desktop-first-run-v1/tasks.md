## 1. Go host
- [x] 1.1 `server.json` persistence and runtime-switchable proxy target with unchanged header stripping
- [x] 1.2 Origin validation (https only, loopback may use http, no credentials, path or query) and `PA_API_ORIGIN` precedence lock
- [x] 1.3 `GetServerChoice` / `SetServerChoice` bindings with probe and stable error codes
- [x] 1.4 Go tests: validation, round trip, precedence, probe failures, gating

## 2. Web
- [x] 2.1 `desktop-host.ts` bridge wrapper (no-op in browsers)
- [x] 2.2 First-run page before the sign-in gate with inline validation and Chinese error text
- [x] 2.3 "更换服务器" entry in the system devices section (desktop, not locked)
- [x] 2.4 Unit tests with a fake bridge

## 3. Docs
- [x] 3.1 `desktop/README.md`
- [ ] 3.2 Real WebView and remote-server walkthrough (INTEGRATION_PENDING)。验收：`cd desktop && CGO_ENABLED=0 go test ./... && cd .. && bunx playwright test apps/web/tests/e2e/session-auth-live.spec.ts -g '更换服务器|first-run'`；完成判据：真实 MyGo WebView 首次启动可选择远端、origin 校验拒绝凭据/路径/query、探针失败有稳定错误码，且 remote server health/readiness 与登录门联通。当前只有 Go host/unit 与静态 README 证据。
