# Design: `lares-web-reboot-v1`

## 1. Visual & Surface System (Graphite Engineering Studio)
- **Theme**: Dark Graphite default (`#0f1217` canvas, `#141820` sidebar, `#191f28` card, `#212834` raised, `#252d3a` hairline), full Light parity (`#fcfcfd` / `#f4f5f7` / `#ffffff`). All colors consumed strictly via `@pa/tokens` semantic Tailwind classes — zero raw hex in `apps/web/src/`.
- **Single Accent**: `#0A84FF` (`bgBrand`) reserved for active focus, selection, Agent identity, and primary CTA. Every status pairs shape + text + semantic tone (`✓ 已完成`, `△ 等你处理`, `× 执行失败`, `○ 工作中`, `? 状态未知`).
- **Elevation**: Opacity + hairline + short soft shadows (`hudShadowControl`, `hudShadowFloat`, `hudShadowLift`, `hudShadowKey`), avoiding heavy blur slabs.
- **Typography**: Inter Variable + system CJK fallback; negative tracking (`-0.01em` to `-0.045em`) strictly on headings/display; system monospace for code/paths/SHAs/runtime IDs.

## 2. Directory & Layer Architecture (`apps/web/src/`)
```text
apps/web/src/
  app/           # router.tsx, app-store.ts, live-bootstrap.ts, control-plane-stream.ts, api-transport.ts
  app-shell/     # CapsuleShell, CapsuleDragBar, LeftCapsule, RightCapsule, TwoSlotStage, ContextDrawer, MobileDock, DirectoryPopover
  primitives/    # IconButton, StatusPill, UnknownState, ScreenShareMask, ConfirmDialog, EmptyLiveState, Keycap, ...
  features/
    herdr/       # herdr-store.ts, HerdrSessionList, HerdrTranscript, InteractiveCliPrompt, TerminalFlip (lazy xterm)
    orchestration/ # subagent-store.ts, SubagentTree, RoleLane, NativeSwarmBoard, BtwSheet, ContextXRay, PromptQueue, HandoffCard
    quota/       # quota-store.ts, QuotaPanel, QuotaRow (strict 7 rows)
    machines/    # MachinePicker, WakeMachineCard, RemoteDesktopStatus
    ide/         # IdeWorkbench, FileTree, QuickOpen, WorkspaceSearch, ReadOnlyCodeView, SensitiveFileMask
    git/         # GitWorkbench, ChangesList, DiffReview, CommitLaneGraph, WorktreeLeases
    studio/      # RichDocumentStudio, RichReadMode, RichBlockEditor, MarkdownSourceMode, LazyMermaid
    media/       # MediaWorkbench, ImageViewer, AnnotationLayer, VideoViewer, AudioViewer, DocumentViewer, OtherMediaViewer
```

## 3. Startup, Transport & 60fps Streaming
1. Initialize theme/density preferences.
2. Call `GET /api/v1/mira/bootstrap` through centralized `api-transport.ts` (Zod-validated via `@pa/contracts`).
3. Open ONE persistent `ControlPlaneStream` against canonical **`GET /v1/ui/events`** (`seq` dedupe, `Last-Event-ID` / `since_seq` resume, `correlation_id` grouping).
4. Batch incoming SSE events via `requestAnimationFrame` into external stores subscribed with `useSyncExternalStore`.
5. Freeze completed transcript blocks as immutable items; apply `content-visibility: auto` on long lists and collapsible role lanes (50+ agents smooth at 60fps).
6. Fail-closed states: `connecting → connected_awaiting_snapshot → synced → recovering → unavailable | reconcile_required`. Zero silent mock fallbacks outside `?mode=mock`.

## 4. Pre-M0 Contract Reconciliations (Code-Verified)
1. **SSE Endpoint**: Canonical `GET /v1/ui/events` (`server/src/http/server.ts:1179` + `packages/api-client/src/personal-assistant.ts:1420`).
2. **Quota Unknown-Not-Zero**: Add additive `measurement_state: 'measured' | 'estimated' | 'unknown'` to `NativeAgentQuotaItemSchema` (`packages/contracts/src/mira-orchestration.ts`) and emit `'unknown'` instead of projecting `0` in `server/src/routes/mira-v7-routes.ts` & `server/src/fleet/quota.ts`.
3. **7-Row Quota Order**: Fixed `AGENT_RUNTIME_IDS` (`agy`, `kimi`, `claude_code`, `codex`, `pi`, `gemini`, `ollama`).
4. **Error Envelope**: Centralized `ApiErrorView` (`status`, `code`, `message`, `recovery`, `correlation_id`).
5. **Frozen `data-testid` Map**: Locked across all 4 OpenSpec capability files below.
