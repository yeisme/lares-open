# Proposal: `lares-web-reboot-v1` (Ground-Up Graphite Engineering Studio Frontend)

## Why
The previous `apps/web/` implementation suffered from incremental layout drift, weak typography/surface discipline, and AI-dashboard visual clutter. Because `apps/web/` has been deleted, we have a clean slate to build a studio-grade, evidence-first engineering workbench directly aligned with Lares's verified backend (`server/`), Go node (`node/`), and frozen contracts (`packages/contracts/`).

## What Changes
1. **M0 Foundation & 5 Contract Reconciliations**: Lock canonical SSE (`/v1/ui/events`), fix Quota unknown-not-zero (`measurement_state`), enforce 7-row `AGENT_RUNTIME_IDS` ordering, standardize `ApiErrorView` with `recovery`, and bootstrap a clean React 19 + Vite + Tailwind v4 `apps/web/` with `useSyncExternalStore` + Fail-Closed states.
2. **M2 Graphite Floating-Capsule Shell**: Implement exact `32px` empty drag bar, `40px` Left (`5+1` nav + mode switch) & Right (`8` tools, single source of truth) capsules, `TwoSlotStage` + single `360px` `ContextDrawer`, `1024px` right-capsule fold, and `390×844` mobile `4+1` dock + Bottom Sheets.
3. **M3 Alma-Herdr**: Machine Picker, attention-sorted sessions (`Needs you → Working → Settled`), folded transcript steps, live-guarded 1-Tap `1/2/3/Esc` CLI prompt cards, and strictly lazy-loaded `terminal-flip`.
4. **M4 Capability-Honest Multi-Agent Orchestration**: Role-lane Subagent Tree (`depth <= 2`), AGY/Kimi exclusive `NativeSwarmBoard` with explicit unsupported-runtime lock, zero-pollution `/btw` (`⌘/`), Context X-Ray, Prompt Queue, Handoff, and Checkpoint Rewind/Fork.
5. **M5 Pure 7-Agent Quota & Machines**: 7-row reconciliation table (unknown-not-zero, zero Magpie/paywalls) + SSH/WoL/Cloud VM/423-Locked/loopback Remote Desktop workbench.
6. **M6 Lightweight IDE & Full Git/Worktree**: 3-pane read-only/inline-edit IDE (Owner `.env`/`.ssh/config` behind Screen-Share Mask, `expected_mtime_ms` conflict guard, Cursor/VS Code jump) + Git Changes/Hunk Diff/SVG Commit Graph/3-gate Worktree deletion.
7. **M7 Zero-TipTap Rich Text & 6-Category Media Studio**: Dual-state `raw_markdown ⇄ blocks` with lazy sanitized Mermaid + 6-category Media (`image/video/audio/pdf/table/svg` + `Other` bucket for `html`/`model3d`).
8. **M8 Full Verification & Visual Freeze**: All repo gates (zero `go test -race`), 3-viewport Playwright visual matrix (`1440×900`, `1024×768`, `390×844`), and redacted `temp/integration-test-runs/<run-id>/summary.json`.

## Non-Goals
- No SaaS monetization, pricing tables, or third-party quota gateways (zero Magpie).
- No Monaco, CodeMirror, TipTap, ProseMirror, Yjs, CopilotKit, TanStack, Redux, or dnd-kit.
- No eager loading of `@xterm/xterm` or Mermaid on initial page load.
