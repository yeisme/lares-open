status: draft
owner: agent/lares
updated: 2026-12-11
openspec: openspec/changes/lares-web-reboot-v1

# ADR 0012: Web Frontend Ground-Up Reboot — Graphite Engineering Studio

- **Status**: Proposed (Ready for M0 Execution)
- **Date**: 2026-12-11
- **Supersedes**: Incremental patching of legacy `apps/web/` shell (legacy `apps/web/` removed for clean-slate rebuild)
- **Related**: ADR 0005 (`0005-agent-team-ux.md`), ADR 0009 (`0009-ia-5-plus-1-convergence.md`), ADR 0010 (`0010-web-vnext-directory-tree-and-beeswarm.md`), ADR 0011 (`0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md`)

## 1. Context

Previous incremental iterations of `apps/web/` accumulated inconsistent visual density, overlapping layout geometry, duplicated navigation bars, and generic AI-dashboard aesthetics that diverged from Lares's core identity as a **local-first, BYOK, open-source engineering studio and multi-machine Herdr control plane**.

The legacy `apps/web/` directory has been removed so the Web client can be rebuilt cleanly from scratch on top of the verified backend (`server/`), Go node (`node/`), frozen contracts (`packages/contracts/`), and design tokens (`packages/tokens/`, `packages/ui-kit/`).

## 2. Core Architectural Decisions

### D1. Visual Direction: Graphite Engineering Studio
- **Default Desktop Theme**: Dark Graphite (`bgBackground #0f1217`, `bgSidebar #141820`, `bgCard #191f28`, `bgSurfaceRaised #212834`, `bgHairline #252d3a`), with full parity Light theme (`#fcfcfd` / `#f4f5f7` / `#ffffff`).
- **Single Accent Discipline**: `#0A84FF` (`bgBrand`) is the sole accent color (active focus, selection, Agent identity, primary CTA). Zero gradients, zero neon glows, zero raw hex in component files (all via `@pa/tokens` semantic Tailwind classes).
- **Typography**: Inter Variable + system CJK fallback; negative tracking (`-0.01em` to `-0.045em`) strictly on headings/display; monospace strictly for code, paths, SHAs, and runtime IDs.
- **Anti-AI-Slop Rules**: No chat-bubble walls, no avatar walls, no fake marketing metrics, no fake "thinking" spinners hiding missing data, no SaaS upgrade/paywall copy.

### D2. Strict Three-Boundary Layout & Responsive Geometry
- **Desktop (`>= 1100px`, verified at `1440×900`)**:
  - `capsule-drag-bar`: strictly `32px` empty drag strip (`0` buttons/text/inputs).
  - `capsule-left` & `capsule-right`: `40px` height pinned at `top: 0`, horizontally non-overlapping (`left: 16px` / `right: 16px`, `max-width: min(440px, calc(50vw - 32px))`).
  - `capsule-left`: fixed `5+1` navigation (`nav-inbox`, `nav-bots`, `nav-agents`, `nav-connectors`, `nav-assets`, `nav-system`) + `shell-mode-switch` (`Mira Bots` / `Alma-Herdr`) + sync dot. Nested `tree-*` opens only as a popover.
  - `capsule-right`: **Single Source of Truth** for exactly 8 workspace tools (`tool-herdr`, `tool-swarm`, `tool-quota`, `tool-machines`, `tool-ide`, `tool-git`, `tool-studio`, `tool-media`). Never duplicated in page content.
  - `TwoSlotStage`: starts at `y = 40px`; 1 main canvas (`minmax(0, 1fr)`) + at most ONE `360px` `ContextDrawer`.
- **Tablet / Narrow Desktop (`< 1100px`, verified at `1024×768`)**:
  - `capsule-right` collapses to a single `40px` Tools trigger opening an 8-item popover.
  - `ContextDrawer` becomes a floating overlay (`width: min(360px, calc(100vw - 32px))`), never crushing main content below `640px`.
- **Mobile (`390×844`)**:
  - No drag bar, no desktop capsules.
  - `48px` top context bar + single-column stage + `4+1` bottom dock (`inbox`, `bots`, `agents`, `assets`, `nodes`) with `44px` minimum touch targets and `env(safe-area-inset-bottom)`.
  - Context drawers become Bottom Sheets; `/fleet` is strictly read-only on mobile.

### D3. Five Pre-M0 Contract Reconciliations (Mandatory Before M2)
1. **Canonical SSE Endpoint**: Standardize on **`GET /v1/ui/events`** (owner-scoped auth, cursor/seq dedupe, lock-screen redaction) wrapped in a single `ControlPlaneStream` instance. `/v1/events/stream` remains internal audit-only.
2. **Quota Unknown-Not-Zero**: Add additive `measurement_state: 'measured' | 'estimated' | 'unknown'` (default `'unknown'`) to `NativeAgentQuotaItemSchema` and stop projecting missing windows as `0` in `server/src/routes/mira-v7-routes.ts` and `server/src/fleet/quota.ts`. UI renders `未知` whenever `measurement_state === 'unknown'`.
3. **Strict 7-Row Quota Order**: Always render exactly 7 rows in `AGENT_RUNTIME_IDS` order (`agy`, `kimi`, `claude_code`, `codex`, `pi`, `gemini`, `ollama`).
4. **Unified API Error Envelope**: Map every API error through a single `ApiErrorView` (`status`, `code`, `message`, `recovery`, `correlation_id`) surfacing actionable recovery guidance for `401`, `409`, `423`, and `503`.
5. **Frozen `data-testid` Contract**: Lock all shell, orchestration, quota, and workbench `data-testid` identifiers in `openspec/changes/lares-web-reboot-v1/`.

### D4. Zero Heavy Shells & 60fps External-Store Streaming
- **Hard Bans**: No Monaco, CodeMirror, TipTap, ProseMirror, Yjs, CopilotKit, TanStack, Redux, or dnd-kit.
- **Lazy Terminal**: `@xterm/xterm` is strictly lazy-loaded only after the user explicitly triggers `terminal-flip`, and destroyed on close.
- **State & Streaming**: `useSyncExternalStore` + `requestAnimationFrame` batched commits; completed transcript blocks freeze as immutable objects; `content-visibility: auto` for 50+ agents in collapsible role lanes.
- **Fail-Closed Honesty**: Live API is the sole production source; zero silent mock fallbacks outside explicit `?mode=mock`.

## 3. Consequences

- Clean 4-layer frontend structure (`app/`, `app-shell/`, `features/`, shared primitives) with strict non-overlapping file leases per milestone (`M0` → `M8`).
- Every milestone is gated by deterministic Vitest unit tests, bundle/selector checks, and real-browser Playwright visual regression across `1440×900`, `1024×768`, and `390×844`.
