## 1. Live preview wiring
- [x] 1.1 Split hc and workspace socket resolution; log the chosen socket
- [x] 1.2 herdr workspace client, projection sync with backoff, disconnect marking
- [x] 1.3 Real pane screen/keys via the workspace client (allowlisted keys, 423 when locked)
- [x] 1.4 Normalize fleet origin allowlist; forward Host from the vite proxy
- [x] 1.5 Surface fleet terminal errors; stop reconnecting on fatal codes
- [x] 1.6 `scripts/dev-live.sh` + `task dev:live`
- [x] 1.7 Unit tests: socket resolution, backoff, projection, screen/keys, origin normalization

## 2. ACP interaction
- [x] 2.1 Map tool_call / tool_call_update / plan / thought to run steps
- [x] 2.2 Optional RunStepItem fields (detail, diff, entries, status_raw)
- [x] 2.3 Stream chat.turn_delta into a live bubble; step detail rendering
- [x] 2.4 Provider billing/auth/rate-limit errors reported as rejected
- [x] 2.5 DeepSeek 编码助手 starter bot bound to rt_dsh
- [x] 2.6 herdr read-only mirror tab per ACP thread (`PA_ACP_HERDR_MIRROR=1`), transcript redaction, tab reuse after restart
- [x] 2.7 Interactive mirror: `⌨` tab REPL posts to loopback `/v1/acp-mirror/input` with a per-thread 0600 token; delivered through `sendBotMessage`; tokens reload after restart; team threads read-only

## 3. Visual refresh and presets
- [x] 3.1 Connector preset catalog (server-aligned + 8 new), live fail-closed
- [x] 3.2 Alma-style shell, sidebar and chat surfaces
- [x] 3.3 Floating agent composer: 30rem corner-anchored, dense composer, status and actions as small bottom-right buttons
- [x] 3.4 Team inspector gets a 待处理 tab; `pane=action` deep links from 调度台 land there (fixes bots-routing B1)

## 4. Verification
- [x] 4.1 Server tests and type checks
- [x] 4.2 Web unit, selector gate, e2e on port 4290
- [x] 4.3 Live evidence under temp/integration-test-runs/live-acp-alma-20261116/
