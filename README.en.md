# Lares

> **An open-source, local-first desktop client and control plane for your One-Person Company & Personal AI Steward.**
> [中文](./README.md) | [System Architecture](./docs/architecture/overview.md) | [One-Person Company Blueprint](./docs/architecture/one-person-company-architecture.md) | [Docs Index](./docs/README.md)

**Lares** (named after the Roman guardian spirits of the household and estate) is built for **indie hackers and solo builders** who want more than a chat window or a developer-only SDK:

- **Hire & Manage Your AI Team**: Recruit from role templates, run sandboxed trial interviews before hiring, organize reporting lines in an Org Chart, enforce per-employee run/token budgets, and bring your own agents (**BYOA**: Claude Code, Codex, OpenClaw, Hermes, local Ollama).
- **Autonomous Scheduling & Staged Playbooks**: Schedule recurring work via `Routines` (`cron` / `once` / `webhook` / `event`) and chain multi-agent handoffs via `Staged Playbooks`. You act as the **Board** — approving intent contracts, hard-stop actions, and verifiable completion evidence.
- **Personal Asset & Resource Steward**: Read-only aggregation of your local workspaces, repos, AI artifacts, multi-machine compute nodes & ports, LLM usage/costs, and personal subscriptions — patrolled proactively by a **Steward Agent** that surfaces anomalies and approval-gated cleanup proposals.
- **Native Desktop Shell + Zero-Port Edge Nodes**: Lightweight `CGO_ENABLED=0` Go native desktop host (`desktop/` via MyGo, no Electron) with embedded PGlite, tray, global hotkey capsule, and opaque file bridge, paired with zero-listening-port `lares-node` (`node/`) over stdio NDJSON.

---

## Monorepo Layout

- `server/` — Bun + TypeScript control plane (Drizzle ORM, PGlite / PostgreSQL, RunKernel, Routines, Proactive Governance, Fleet Hub, Plugins, CLI/MCP).
- `node/` — Static Go binary `lares-node` (`CGO_ENABLED=0`, `lares.node.v1` stdio NDJSON, zero open ports).
- `packages/` — Shared contracts & core (`@pa/contracts`, `@pa/api-client` / `@pa/api-mocks`, `@pa/client-core`, `@pa/ui-kit`, `@pa/tokens`, `@pa/dsh-plugin`).
- `apps/` — React 19 + Tailwind v4 workbench (`apps/web`) and mobile companion (`apps/mobile`).
- `desktop/` — Native Go desktop host (`desktop/` via MyGo) with loopback daemon, capsule overlay, and local file/port bridges.

---

## Wave P1 commercial launch status

The commercial contract was frozen at `cc501a7`. The specifications and launch kit are ready. The commercial runtime awaits post-merge verification. Its scope covers Polar checkout and offline Ed25519 licensing, three free sandbox trials per Pack, outbound DLP for interactive replay files and revocable links, an ROI ledger with explicit cost assumptions, and a redacted Enterprise Security & Procurement Kit. [Delivery checklist](./openspec/changes/lares-commercial-growth-launch-v1/tasks.md)

The launch kit includes bilingual copy, a 30-second demo, a comparison with measurement notes, and operator instructions for pricing and fulfillment. [Launch copy](./docs/launch/PRODUCT_HUNT_LAUNCH.md) · [Comparison matrix](./docs/launch/BENCHMARK_COMPARISON.md) · [Pricing and licensing](./docs/launch/PRICING_AND_PACKAGING.md)

## Implemented capabilities

> Single source of truth: all capabilities listed below are implemented and verified in the codebase.

- **Research, watchers and venture launch** (`feat/native-research-watch-launch`). Rank sourced opportunities, watch a release without using model tokens on unchanged checks, and preview a venture before creating its resources. Seven official Packs are available. [Delivery record](./openspec/changes/lares-native-research-watch-venture-v1/tasks.md)
- **Gemini Decision 1 and video editing** (`feat/gemini-decision-video-edit`). Evaluate material in batches, review uncertain cuts, then confirm an Editroom handoff or MP4, FCPXML or EDL export with the media extension enabled. [Delivery record](./openspec/changes/lares-gemini-decision-video-edit-v1/tasks.md)

- **Execution Core & Governance**: Persistent `RunKernel`, ReceiptGate, unknown-state reconciliation, Worktree Lease, `Proactive` intent contracts with 7 Hard-Stop checkpoints, `Routines` (`cron` / `once` / `webhook` / `event`), `Staged Playbook Runs`, `Run Budgets`, `desktop/` MyGo native host (`CGO_ENABLED=0`), `node/` zero-port `lares-node`, and declarative/sandbox page plugins (`server/src/plugins/`).
- **Hiring, Org Governance & BYOA (Implemented)**: [`lares-hiring-org-v1`](./openspec/changes/lares-hiring-org-v1/proposal.md) — Hiring Studio JD templates, sandboxed Trial Runs, hire/reporting lifecycle (`/v1/hiring/*`), acyclic Org Chart & Chief of Staff intent planning (`/v1/org/*`), and external BYOA adapters (`/v1/byoa/*`).
- **Personal Asset Hub & Steward Patrol (Implemented)**: [`lares-asset-hub-v1`](./openspec/changes/lares-asset-hub-v1/proposal.md) — Read-only aggregation across 5 asset domains with sensitive-path hard blocking (`/v1/assets/*`), proactive Steward briefs and approval-gated cleanup proposals (`/v1/steward/*`), and 3-minute desktop asset onboarding (`/v1/onboarding/assets*`).
- **Product Closure, Pane Workbench & Distribution (Implemented)**: [`lares-product-closure-v1`](./openspec/changes/lares-product-closure-v1/proposal.md)
  - **VS Code × Claude Desktop Pane Workbench**: `apps/web` features collapsible/dockable right & bottom secondary panes (Workspace / Overview & Artifacts / Memory & Skills), a 36px `FixedNoticeBar`, auto-ready local runtime discovery (`codex` / `claude` / `gemini` / `opencode` / `ollama`) with live composer tier switching, and a time-aware live Daily Brief.
  - **7-Provider BYOK Gateway & Tooling**: Built-in 7-provider BYOK gateway (OpenAI, Anthropic, Google Gemini, DeepSeek, OpenRouter, Ollama, Custom), native SSE streaming for OpenAI / Anthropic / Gemini, 18 native & memory tools (`server/src/runtime/native-tools.ts`), and a standard stdio/HTTP MCP Client (`server/src/runtime/mcp-client.ts`).
  - **3-Tier Editable Memory & `SKILL.md`**: Owner-scoped persistent `user_core`, `bot_core`, and `episodic` memories plus procedural `SKILL.md` management (`server/src/memory/`, `/v1/memory/*`).
  - **Telegram Remote Board**: Webhook and local `getUpdates` long-polling bridge (`server/src/channels/telegram.ts`, `/v1/im/telegram*`) with auto-push alerts/briefs and `/status`, `/brief`, `/approve`, `/deny`, and `/ask` reply forwarding.
  - **Team Packs & Packaging**: `lares-packs` import/export for roles, skills, and routines (`server/src/packs/`, `/v1/packs*`), self-host Docker installer [`install.sh`](./install.sh), cross-platform release workflow [`.github/workflows/release.yml`](./.github/workflows/release.yml), and Homebrew formula [`packaging/homebrew/lares.rb`](./packaging/homebrew/lares.rb).
- **Architecture Blueprints**: [`one-person-company-architecture.md`](./docs/architecture/one-person-company-architecture.md) | [`product-closure-ux.md`](./docs/design/product-closure-ux.md)

---

## Quick Start

```bash
bun install
bun run build:web
bun run dev           # Start control plane (default port 28878)
bun run dev:live      # Start Vite dev server (4238, proxied to 28878)
bun run dev:mock      # Start UI in contract mock mode (?mode=mock)
bun run demo          # In-memory loopback demo control plane
```

## Build & Verify

```bash
bun run typecheck
bun run lint
bun run test          # server + web/mobile/dsh-plugin + node/desktop Go tests (no -race)
bun run build         # Build web assets + static lares-node binary
bun run build:desktop # Build MyGo native desktop app (CGO_ENABLED=0)
bun run verify        # Produce redacted verification evidence in temp/integration-test-runs/
```

## License

Released under the **MIT License**. See [LICENSE](./LICENSE).
