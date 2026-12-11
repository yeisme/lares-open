# Implementation Tasks: `lares-web-reboot-v1`

> **Hard Invariants Across Every Wave**:
> - **NEVER** run `go test -race`.
> - **NEVER** introduce Monaco, CodeMirror, TipTap, ProseMirror, Yjs, CopilotKit, TanStack, Redux, or dnd-kit.
> - **NEVER** eagerly import `@xterm/xterm` or Mermaid (strictly lazy-loaded).
> - **NEVER** hardcode hex colors or naked CSS selectors in `apps/web/src/`.
> - **ALWAYS** inspect real Chromium screenshots (`1440×900`, `1024×768`, `390×844`) before signing off any UI wave.

## M0: Contract Reconciliation & Clean Frontend Foundation
- [ ] **M0.1** (Backend/Contracts Lease: `packages/contracts/src/mira-orchestration.ts`, `server/src/fleet/quota.ts`, `server/src/routes/mira-v7-routes.ts`): Add additive `measurement_state: 'measured' | 'estimated' | 'unknown'` to `NativeAgentQuotaItemSchema`; stop projecting missing windows as `0`; preserve strict 7-row `AGENT_RUNTIME_IDS` order; add unit tests.
- [ ] **M0.2** (API-Client/Transport Lease: `packages/api-client/src/`): Confirm canonical SSE `GET /v1/ui/events` helper and unified `ApiErrorView` (`status`, `code`, `message`, `recovery`, `correlation_id`) mapper.
- [ ] **M0.3** (Web Foundation Lease: `apps/web/`): Scaffold clean React 19 + Vite + Tailwind v4 `apps/web/` importing `@pa/tokens`, `@pa/ui-kit`, `@pa/contracts`, `@pa/api-client`; implement `LiveStore` (`useSyncExternalStore`), single `ControlPlaneStream` (`/v1/ui/events`), `/api/v1/mira/bootstrap` loader, Dark Graphite / Light toggle, and Fail-Closed empty/error states.
- [ ] **M0 Gate**: `bun run typecheck`, `node scripts/check-ui-selectors.mjs`, unit tests for bootstrap/fail-closed/SSE dedupe, zero banned packages in `apps/web/package.json`.

## M2: Graphite Floating-Capsule Shell
- [ ] **M2.1**: Implement `CapsuleDragBar` (32px empty), `LeftCapsule` (40px, `top: 0`, 5+1 `nav-*` + `shell-mode-switch` + sync dot + `DirectoryPopover`), `RightCapsule` (40px, `top: 0`, exact 8 `tool-*` single source of truth).
- [ ] **M2.2**: Implement `TwoSlotStage` (`y = 40px`, main canvas + at most one `360px` `ContextDrawer`), `<1100px` right-capsule fold & overlay drawer, and `390×844` mobile `48px` top bar + `4+1` bottom dock + Bottom Sheet.
- [ ] **M2 Gate**: Playwright geometry assertions across `1440×900`, `1024×768`, and `390×844` + visual screenshot inspection.

## M3: Alma-Herdr Mode
- [ ] **M3.1**: Implement `HerdrSessionList` (Machine Picker, workspace filter, strict `Needs you → Working → Settled` sort, `herdr unavailable/not installed` honest states).
- [ ] **M3.2**: Implement `HerdrTranscript` (folded steps, grouped reads/edits), live-guarded `InteractiveCliPrompt` (`1/2/3/Esc`, `prompt_not_open`/`agent_blocked` handling), and strictly lazy-loaded `TerminalFlip` (`@xterm/xterm` zero initial chunk).
- [ ] **M3 Gate**: Vitest + Playwright verifying zero xterm chunk before click, live guard, and clean teardown on close.

## M4: Capability-Honest Agent Orchestration
- [ ] **M4.1**: Implement `SubagentTree` with `RoleLane` grouping (depth `1..2`, reject depth `3`, single primary action per status, non-destructive `model-swap` lineage).
- [ ] **M4.2**: Implement `NativeSwarmBoard` (strictly `agy` & `kimi` only; disabled with explicit explanation on other runtimes) + `/btw` (`⌘/`, `pollutes_main_context: false`, insert/promote) + `ContextXRay` + `PromptQueue` + `HandoffCard` + `CheckpointCard`.
- [ ] **M4 Gate**: Unit + Playwright tests verifying 50-agent smooth rendering, depth-3 rejection, Swarm gating, and `/btw` zero context mutation.

## M5: Pure 7-Agent Native Quota & Machines
- [ ] **M5.1**: Implement `QuotaPanel` (compact 7-row table in `AGENT_RUNTIME_IDS` order, `未知` when `measurement_state === 'unknown'`, zero Magpie, zero paywall copy).
- [ ] **M5.2**: Implement `machines/` (`MachinePicker`, `WakeMachineCard` for WoL/Cloud VM/SSH probe + `auto_attach_herdr`, `423 Locked` recovery, loopback `RemoteDesktopStatus`).
- [ ] **M5 Gate**: Verify exact 7 rows, unknown-not-zero rendering, and 423 recovery UI.

## M6: Lightweight IDE & Full Git/Worktree
- [ ] **M6.1**: Implement `IdeWorkbench` (3-pane `208px / 1fr / 208px` on desktop, drawers on narrow viewports, `<pre><code>` tokenized read-only/inline edit, `⌘P` Quick Open, `⌘⇧F` Regex Search max 500, Owner `.env`/`.ssh/config` behind `ScreenShareMask`, `expected_mtime_ms` conflict block, VS Code/Cursor jump).
- [ ] **M6.2**: Implement `GitWorkbench` (Changes/Staged/Unstaged/Conflicted, `hunk_id` stage/unstage, `merge-tree` preview, native SVG `CommitLaneGraph`, Branches/Stashes, 3-gate Worktree deletion + `confirmed_by_owner` modal for destructive ops).
- [ ] **M6 Gate**: Verify zero Monaco/CodeMirror, Screen-Share Mask default ON for `.env*`, SVG commit graph, and 3-gate worktree protection.

## M7: Zero-TipTap Rich Text & 6-Category Media Studio
- [ ] **M7.1**: Implement `RichDocumentStudio` (`raw_markdown ⇄ blocks`, Read/Block-Edit/Raw-Markdown modes, stable heading IDs, TOC, `/` inserter, lazy sanitized Mermaid SVG with source fallback, LaTeX, Callout, Table, Checklist, highlight-to-quote).
- [ ] **M7.2**: Implement `MediaWorkbench` (strictly 6 top-level categories: `image/video/audio/pdf/table/svg` + `Other` bucket for `html`/`model3d`; Image Before/After slider + percentage `rect/arrow/point` annotations → `@media`; Video `±1f`/A-B loop/Gemini Decision 1 3-zone cut timeline; Audio SVG waveform + clickable transcript cues).
- [ ] **M7 Gate**: Verify zero TipTap/ProseMirror/Yjs, lazy Mermaid chunk, 6 top-level categories, and percentage annotation contract.

## M8: Integration, Performance & Visual Freeze
- [ ] **M8.1**: Run full gate suite (`check-docs`, `openspec validate --all --strict --no-interactive`, `typecheck`, `lint`, `test`, `check-ui-selectors`, `check-primary-actions`, `check:ui-debt`, `check-bundle-budget`, `third-party-notices --check`, `verify` — strictly zero `go test -race`).
- [ ] **M8.2**: Execute full 3-viewport Playwright visual matrix (`1440×900`, `1024×768`, `390×844`) + 30-Bot / 50-Agent stress check + `prefers-reduced-motion` check + manual visual review of every screenshot.
- [ ] **M8.3**: Write redacted integration evidence to `temp/integration-test-runs/<run-id>/` (`summary.json` with `status: "passed"`).
