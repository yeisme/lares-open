# Lares Open — Frontend Ground-Up Redesign & Research Brief

> **To external Chat Agents / Designers / Frontend Architects:**
> The previous `apps/web/` frontend has been **intentionally deleted** from this open-source repository because its visual craft, typography, layout rhythm, and interaction polish fell short of studio-grade expectations.
> The **backend control plane (`server/`)**, **Go node daemon (`node/`)**, **frozen Zod/TypeScript contracts (`packages/contracts/`)**, **architecture decisions (`docs/adr/0011-*.md`)**, and **OpenSpec (`openspec/changes/mira-studio-v7/`)** are complete and verified.
>
> Your mission is to research this codebase, propose a genuinely **flagship, studio-grade Web frontend architecture & visual design system from scratch** (zero generic AI-dashboard slop), and provide an actionable implementation blueprint.

---

## 1. What Already Exists in This Repository (Read These First)

| Layer | Path | What Is Ready |
| --- | --- | --- |
| **Frozen Contracts** | `packages/contracts/src/` | `mira-orchestration.ts` (7-Agent native quota, AGY/Kimi exclusive Swarm, Subagent depth ≤ 2, `/btw` zero-pollution), `git-management.ts` (porcelain, hunk staging, commit graph, worktrees, checkpoints), `ide-workbench.ts` (quick-open, regex search, outline, problems, Owner `.env`/`.ssh` access), `richtext-and-media.ts` (dual-state rich doc + 6-category media) |
| **Control Plane (`server/`)** | `server/src/routes/mira-v7-routes.ts` | Live REST APIs: `/api/v1/mira/bootstrap`, `/api/v1/mira/sessions*` (real local Herdr discovery + transcript + 1-tap reply), `/api/v1/quota/agents` (7-Agent native quota), `/api/v1/git/{changes,stage,commit,graph,branches,stashes,sync,merge-tree,worktrees}`, `/api/v1/ide/{tree,file,diff,search,quick-open,outline,file-save}`, `/api/v1/mira/{btw,subagents,swarm/validate,handoff,devices/ssh-hosts}` |
| **Runtime & Fleet (`server/`)** | `server/src/fleet/` & `server/src/runtime/` | `herdr-live-adapter.ts`, `herdr-transcript-parser.ts`, `quota.ts`, `ssh-config-parser.ts`, `device-wake.ts` (WoL), `remote-desktop-tunnel.ts`, `btw-ephemeral.ts`, `subagent-manager.ts`, `exclusive-swarm-bridge.ts`, `handoff-and-rewind.ts`, `worktree.ts` |
| **Go Node (`node/`)** | `node/internal/` | Zero-port `CGO_ENABLED=0` static binary (`gitx/porcelain.go`, `fsx/ide.go`, `quota/native.go`, `security/pathguard.go`, `server/mira_rpc.go`) |
| **Specs & ADRs** | `docs/adr/0011-*.md` & `openspec/changes/mira-studio-v7/` | Locked product decisions, capability matrix, and acceptance criteria |
| **Mobile Companion** | `apps/mobile/` | Mobile companion with 1-tap `1/2/3` Needs-you replies, WoL wake, thumb PTY bar, 7-Agent quota summary |

---

## 2. Product Vision & Visual Benchmark

Lares is a **local-first, BYOK, open-source AI Agent Harness & Multi-Machine Herdr Client** (strictly **zero SaaS monetization/paywalls**).

### Aesthetic & Interaction Benchmarks
1. **Mira Studio (`mirasim.ai`) Floating-Capsule Shell**:
   - Ultra-clean `32px` empty top drag bar (zero noisy top nav links).
   - Top-pinned `40px` Left & Right Floating Capsules (aligned cleanly at top, tactile glass/elevation craft, negative display letter-spacing `-2%` to `-4%` on headings like Apple Music / Linear / Figma).
   - **Single Source of Truth**: Right Floating Capsule is the ONLY selector for workspace tools — **zero duplicate tab bars** inside the workspace card.
2. **Alma-Herdr (`alma.now/herdr`) Session Experience**:
   - Machine Picker (`This computer ⌄` / SSH hosts / sleeping devices with 1-tap Wake-on-LAN) → `Bots | Herdr` mode switch → Workspace Filter Strip → Attention-sorted list (**`Needs you`** → **`Working`** → **`Settled` grouped by workspace**).
   - **Transcripts, NOT raw scrollback**: Folded tool chips (`Read 2 files >`, `Edited 2 files >`), **1-Tap interactive CLI prompt cards (`1 / 2 / 3 / Esc`)**, and **Flip-to-Real-Terminal (`>_`)** that flips the whole card cleanly into a lazy-loaded terminal (NEVER jam a black terminal drawer underneath chat).
3. **Professional Engineering Workbench (`Codex Desktop` / `Orca` / `T3 Code`)**:
   - Supports 50+ concurrent agents cleanly: instant visibility into who is working, who needs input, who is blocked, and peer/supervisor escalation.
   - Smooth toggle between social/editorial Bots coordination and focused pro-engineering split workbench.

---

## 3. Non-Negotiable Product & Engineering Constraints

1. **Capability-Honest Multi-Agent Model**:
   - **Native `Swarm` is STRICTLY exclusive to `Antigravity (AGY)` and `Kimi Code`**.
   - **`Claude Code`, `Codex`, `pi`, `Gemini CLI`, `Ollama`** default to rich **Subagent trees (`depth <= 2`)** with brief, tool traces, steer, model-swap rerun, and worktree diff merge.
   - **First-class `/btw` Ephemeral Side-Question (`⌘/`)** works on ALL runtimes with **`0` main-context writes**, dismiss (`Esc`), insert-to-main, or promote-to-subagent.
   - Plus Prompt Queue, Context Window X-Ray & `/compact`, Checkpoint Rewind/Fork, and Cross-Agent `/handoff`.
2. **Pure 7-Agent Native Quota Visibility (ZERO Third-Party Gateways)**:
   - Show native 5h/7d quota windows, token counts, and reset countdowns directly for: **Antigravity, Kimi Code, Claude Code, Codex, Gemini CLI, pi, Ollama**. Do NOT integrate Magpie or billing paywalls.
3. **Four Zero-Heavy-Shell Workbench Pillars**:
   - **Full Git & Worktree Studio**: File/hunk stage & unstage, commit/amend/AI commit msg, multi-lane SVG Commit Graph, branches/stash, 3-way conflict handoff to Agent, plus full `~/.herdr/worktrees/` lifecycle (`WorktreeLease`, Hidden Git Ref Checkpoints `refs/pa/checkpoints/`, `merge-tree` dry-run, 3-step safe cleanup gate).
   - **Lightweight IDE**: File tree, multi-tab, `⌘P` Quick Open, `⌘⇧F` Regex Search, AST-lite Symbol Outline, Problems & Test Runner (`Ask Agent to Fix`), native inline config editing (`⌘S`), Owner access to `.env*` / `~/.ssh/config` with 1-click **Screen-Share Mask (`录屏遮罩`)**, and exact-line Cursor/VS Code jump.
   - **Zero-TipTap Dual-State Rich Text Studio**: Editorial read mode (GFM tables, Callouts, `<details>`, formatted LaTeX, inline SVG Mermaid flowcharts, syntax code blocks with Copy/Apply, live TOC, highlight-to-quote) + native split edit mode (`/` block inserter, selection toolbar, `⌘S` write-back).
   - **6-Category Media Studio**: Images (zoom/pan, checkerboard, interactive Before/After drag slider, canvas annotation → `@media` to Agent), Video (`±1f`, speed, A-B loop, Gemini Decision 1 3-zone cut timeline, frame grab), Audio (SVG waveform + clickable transcript), Docs/Data (PDF/CSV/JSON/SVG/HTML), 3D turntable, Unified Gallery.
4. **Hard Technical Bans**:
   - **ZERO heavy editor/IDE shells**: Do NOT introduce Monaco, CodeMirror, TipTap, Yjs, CopilotKit, TanStack, Redux, or dnd-kit. (`@xterm/xterm` is strictly permitted ONLY when lazy-loaded for Flip-to-Real-Terminal.)
   - **Fail-Closed Honesty**: Never silently fall back to fake data when live APIs are unreachable; use explicit `?mode=mock` preview only when requested.
   - **Responsive First**: Both Desktop (`1440×900`) and Mobile (`390×844`) must feel native — zero squished columns, zero clipped capsules.

---

## 4. Questions for External Chat Agents / Research Proposals

When proposing a new frontend solution for `apps/web/`, please provide:
1. **Visual Direction & Design System**: Exact color/surface/elevation palette (light + dark), typography scale (with negative display tracking), icon/chart language, spacing grid, and how to eliminate "AI-generated template" feel.
2. **Spatial & Responsive Layout Architecture**: Exact CSS Grid/Flex geometry for the Floating-Capsule shell across `1440px+`, `1024px`, and `390px` mobile without overlap or clipping.
3. **Component & Primitives Stack**: Recommended lightweight React 19 + Tailwind v4 + Radix/Base-UI + Lucide/custom SVG architecture (zero banned heavy dependencies).
4. **High-Craft Generative UI & Streaming UX**: How to render streaming Markdown, folded tool steps, 1-tap `1/2/3` CLI cards, interactive parameter forms, Mermaid diagrams, and 50-agent Swarm/Subagent status smoothly at 60fps.
5. **Phased Build Plan**: Concrete milestone breakdown with browser visual-regression acceptance criteria before each wave is signed off.
