## Why

The intranet dev preview could not reach the herdr the owner actually uses. The fleet terminal looped on "正在重连（第 N 次）". Fleet writes from `http://<lan-ip>:4238` were rejected as cross-origin. dsh ACP turns showed only plain text, and much of the UI was empty mock space. The owner wants the live preview wired to the deployed herdr and dsh, richer agent interaction that reuses herdr, an Alma-style visual refresh, and more connector presets.

## What Changes

- **herdr sockets:** The herdr workspace manager socket and the herdr-core (`hc`) socket are resolved separately, so a pane-inherited `HERDR_SOCKET_PATH` no longer feeds the hc client. A new workspace client projects the owner's live herdr agent panes into Lares and backs the pane screen/keys endpoints. It polls with backoff reconnect and keys are allowlisted.
- **Fleet origin:** `LARES_FLEET_ALLOWED_ORIGINS` entries are normalized to `URL.origin`. The vite dev proxy forwards the browser Host as `X-Forwarded-Host`, so a LAN-opened preview counts as same-host.
- **Terminal errors:** The fleet terminal client surfaces ticket and stream errors. On origin, auth, not-found or disabled errors it stops reconnecting and shows the reason.
- **Dev preview script:** `scripts/dev-live.sh` (`task dev:live`) starts the live backend (real herdr, dsh ACP, pglite) and vite on `0.0.0.0:4238`, with the LAN origins allowlisted.
- **ACP structured steps:** ACP `tool_call`, `tool_call_update`, `plan` and `agent_thought_chunk` become run steps with bounded detail, diff and plan entries. `chat.turn_delta` streams into a live bubble. Provider billing, auth and rate-limit errors are reported as definite rejections, not "unknown".
- **Starter bot:** A "DeepSeek 编码助手" bot bound to `rt_dsh` is added on startup when `PA_RUNTIME_DSH=1` and the bot is absent.
- **Connector presets:** The mock connector catalog mirrors the server frameworks and adds presets for GitHub, Gitea, Notion, Linear, Google Drive, Telegram, Discord and RSS. Live mode stays fail-closed (未接入).
- **Alma-style shell:** A soft sidebar, breadcrumb header and calmer chat surfaces.

## Impact

- **Server:** `runtime/herdr-workspace.ts` (new), `runtime/herdr-core.ts`, `runtime/acp.ts`, `core.ts`, `office-bridge.ts`, `fleet/guard.ts`, `presets.ts`, `main.ts`.
- **Client:** original BFF client (fleet-api, tooling presets, mock), `packages/contracts` (optional `RunStepItem` fields), and `apps/web` (TerminalView, LiveWorkCard/StepDetail, shell, connectors).
- **Compatibility:** All contract additions are optional. No persistence migration is needed.
