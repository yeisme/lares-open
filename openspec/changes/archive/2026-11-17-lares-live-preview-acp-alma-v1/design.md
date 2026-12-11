## Context

The live backend runs inside a herdr pane and inherits `HERDR_SOCKET_PATH=~/.config/herdr/herdr.sock`. That socket belongs to the herdr workspace manager (`herdr server`, protocol 22, line-delimited `{id: string, method, params}`), not to herdr-core (`hc`, JSON-RPC 2.0 at `$XDG_RUNTIME_DIR/herdr-core/default.sock`). The hc client sent JSON-RPC to the wrong server, so herdr never reported as connected.

## Decisions

- **Two clients, two resolvers.**
  - `resolveHerdrSocketPath` (hc) resolves in this order: `PA_HERDR_CORE_SOCKET`/`HERDR_SOCKET`, then the inherited `HERDR_SOCKET_PATH` (only when `HERDR_PROTOCOL=legacy`), then the XDG hc socket, then the legacy fallback.
  - `resolveHerdrWorkspaceSocket` resolves in this order: `PA_HERDR_WORKSPACE_SOCKET`, then the inherited `HERDR_SOCKET_PATH` if it exists, then `~/.config/herdr/herdr.sock`.
  - Both log their choice once.
- **Projection, not control.** Workspace panes are projected as `HerdrAgentProjection` with source `herdr_workspace` and ref `pane_hw_<pane_id>`.
  - States map as working→working, blocked→blocked, idle/done→idle, anything else→unknown.
  - Panes that vanish are deleted. A socket failure marks panes `disconnected` instead of deleting them.
  - Sync polls every 4s and backs off 2/4/8/15/30s on failure.
- **Keys allowlist.** Only esc, ctrl+c, tab, arrows and enter can be sent, matching the web key bar. Arbitrary text is never forwarded through this path.
- **Origin.** The dev proxy rewrites Host (`changeOrigin`), so the real browser host travels in `X-Forwarded-Host`, which `guard.ts` already honors. Allowlist entries are normalized with `new URL(x).origin`. `dev_owner` mode still requires a loopback client IP, which the proxy satisfies.
- **Fatal terminal errors.** Ticket failures with HTTP 401/403/404 and stream errors `not_found`, `origin_forbidden`, `fleet_requires_auth` and `feature_disabled` stop the reconnect loop. Other failures keep the bounded backoff.
- **ACP mapping is defensive.** Unknown or malformed updates are ignored and never treated as completion. Detail is capped at 2KB, each diff text at 8KB, with at most 20 diffs and 50 plan entries. All text passes the existing secret stripping.
- **Provider errors.** An ACP prompt error matching billing, auth or rate-limit patterns returns `rejected`, because the turn failed before any tool ran. Other errors remain `unknown`, so the owner reconciles.
- **No secrets cross Lares.** dsh reads its key from `~/.dsh`. The adapter env allowlist stays `PATH`/`HOME`/`DSH_HOME`/`DSH_CONFIG`.

## herdr mirror for ACP threads

- **Read-only tail, not `dsh tui --resume`.** The local dsh install has no `tui` profile, and resuming an ACP session id in a TUI is unverified. Instead Lares appends each ACP turn to a plain transcript (`<data>/acp-mirror/<thread>.log`): user text, tool steps, plan, streamed reply, and non-done outcome. All text passes `stripSecretText`.
- **One workspace, one tab per thread.** Tabs live in a dedicated herdr workspace labeled `lares 镜像` (created with `focus: false`). The first mirror reuses the new workspace's initial tab. Later threads use `tab.create` (no focus). The tab runs `tail -n +1 -F <file>` via `pane.send_input`. After a restart, a tab with the same label is reused instead of duplicated.
- **Bypass only.** Mirror failures never affect the turn. Closing the tab does not affect the session.
- **Opt-in.** `PA_ACP_HERDR_MIRROR=1` (on in `scripts/dev-live.sh`, off by default elsewhere).

### Interactive mirror (Lares-owned, no dsh TUI)

- **Why not `dsh tui --resume`.** It needs a `tui` dsh profile (not installed; installing it changes `~/.dsh`) and two clients on one ACP session. A Lares-owned input path is simpler and keeps every turn on the normal queue.
- **Input path.** For bot threads (`bot:<ref>`), the tab runs `server/src/runtime/acp-mirror-tty.ts`. The script follows the transcript and reads lines from the keyboard. Each line goes to `POST /v1/acp-mirror/input` and is delivered with `sendBotMessage`, so the turn gets the same queue, approvals, idempotency and reconcile as a web message. The web thread shows it too. Team threads have no single target and stay read-only.
- **Credential.** Each thread gets one random token, stored as JSON in `<thread>.token` (mode 0600, directory 0700). The server keeps only a sha256 → `{owner, botRef}` map, reloaded from the files on restart. The tab command passes the token *file path*, never the token, so it never shows on screen, in scrollback or in `ps`. The route is loopback-only (403 otherwise), returns 401 for an unknown token, and runs before owner auth because the token is the credential.
- **Upgrade.** Interactive tabs are labeled `⌨ <name>`. A read-only tab with the plain name, left by an older run in the Lares mirror workspace, is closed and replaced.
- **Opt-out.** `PA_ACP_HERDR_MIRROR_INPUT=0` keeps the read-only tail.
