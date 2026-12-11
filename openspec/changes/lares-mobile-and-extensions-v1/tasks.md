# Wave 18（P4）实施任务清单与子 PR 排期

> **执行铁律**：
> 1. 所有子 PR 必须在提交前设置 `LARES_WRITE_SCOPE` 并通过 `scripts/check-staged.mjs`（单次暂存严格 `<= 50` 路径、零构建产物、零凭据）。
> 2. 所有 Go 测试与构建一律执行 `CGO_ENABLED=0 go test -count=1 ./...` 与 `go vet ./...`（**严禁使用 `-race`**）。
> 3. 每个实施子 PR 收尾必须运行 `node scripts/run-verification.mjs`（`bun run verify`）并在 `temp/integration-test-runs/<run-id>/summary.json` 确认 `"status": "passed"`。

---

## W18-0 OpenSpec 规格冻结（文档门禁）

- **目标**：冻结 `openspec/changes/lares-mobile-and-extensions-v1/` 全部提案、设计、规格与任务清单。
- **`LARES_WRITE_SCOPE`**（8 路径）：
  - `openspec/changes/lares-mobile-and-extensions-v1/.openspec.yaml`
  - `openspec/changes/lares-mobile-and-extensions-v1/proposal.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/design.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/tasks.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/specs/mobile-companion-convergence/spec.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/specs/dev-host-isolation/spec.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/specs/vertical-extension-isolation/spec.md`
  - `openspec/changes/lares-mobile-and-extensions-v1/specs/final-route-pruning-and-hardening/spec.md`
- **任务项**：
  - [x] `T-W18-0-1`：创建并冻结 `.openspec.yaml`、`proposal.md`（中文）、`design.md`（含 4 张 Mermaid 图、状态机、TS/Go 接口、失败恢复与数据边界）、4 份 `specs/*/spec.md`（均使用 `## ADDED Requirements`）与 `tasks.md`。
  - [x] `T-W18-0-2`：执行 `openspec validate lares-mobile-and-extensions-v1 --strict --no-interactive` 与 `openspec status --change lares-mobile-and-extensions-v1 --json`，确保零警告、`isPlanningComplete: true` 且零未决占位符。

---

## W18-1 移动端伴侣壳收敛（PWA + Capacitor + `@pa/mobile`）

- **前置依赖**：`W17-1`、`W17-2`、`W17-3`、`W17-4b`。
- **`LARES_WRITE_SCOPE`**（27 路径，严格 `<= 35`）：
  - `packages/client-core/src/mobile-outbox.ts` `[NEW]`
  - `packages/client-core/src/mobile-companion.ts` `[NEW]`
  - `packages/client-core/src/index.ts`
  - `packages/client-core/tests/mobile-companion.test.ts` `[NEW]`
  - `packages/ui-kit/src/mobile-companion.tsx` `[NEW]`
  - `packages/ui-kit/src/index.ts`
  - `packages/ui-kit/src/design-system.test.tsx`
  - `apps/mobile/src/index.ts`
  - `apps/mobile/src/MobileCompanionApp.tsx`
  - `apps/mobile/src/FleetMobile.tsx`
  - `apps/mobile/src/SocialWorkOsMobile.tsx`
  - `apps/mobile/src/e2ee-pairing.ts`
  - `apps/mobile/tests/fleet-mobile.test.tsx`
  - `apps/mobile/tests/mobile-companion.test.tsx`
  - `apps/mobile/tests/social-workos-mobile.test.tsx`
  - `apps/mobile-native/capacitor.config.ts`
  - `apps/mobile-native/src/native-bridge.ts`
  - `apps/mobile-native/tests/native-bridge.test.ts`
  - `apps/web/src/components/mobile/index.ts`
  - `apps/web/src/components/mobile/offline-outbox.ts`
  - `apps/web/src/components/mobile/MobileApprovalSheet.tsx`
  - `apps/web/src/components/mobile/MobileHostBanner.tsx`
  - `apps/web/src/app-shell/AppShell.tsx`
  - `apps/web/public/manifest.webmanifest`
  - `apps/web/public/sw.js`
  - `apps/web/tests/unit/mobile-companion-pwa.test.tsx`
  - `apps/web/tests/unit/mobile-390-audit.test.tsx`
- **任务项**：
  - [ ] `T-W18-1-1`：新建 `packages/client-core/src/mobile-outbox.ts [NEW]` 与 `packages/client-core/src/mobile-companion.ts [NEW]`，抽离 `OfflineOutbox`（保留 `lares.mobile.offline_outbox.v1` 存储键、固定 `Idempotency-Key` FIFO）、`MobileSyncCursor`（`since_seq` 单调游标与 `cursor_expired` 重拉信号）及 `isBiometricLockedError(423)`；在 `packages/client-core/src/index.ts` 导出。
  - [ ] `T-W18-1-2`：新建 `packages/ui-kit/src/mobile-companion.tsx [NEW]`，收敛纯令牌移动端原语 `MobileApprovalSheet`、`MobileHostBanner`、`MobileFleetReadOnlyCard`（全触控热区 `>= 44px`、零 hex 颜色、零裸 CSS、`FleetMobile` 严格「只看，不操作」且锁屏隐藏标题）。
  - [ ] `T-W18-1-3`：收敛 `apps/web/src/components/mobile/`（保留 `index.ts` 兼容重导出以保持 `AppShell.tsx` 调用无缝）与 `apps/mobile/src/`，并核验 `apps/mobile-native/capacitor.config.ts`（`webDir: '../web/dist'`、`cleartext: false`）与 `native-bridge.ts` 对 `HTTP 423` 生物识别解锁、APNs/FCM、E2EE 二维码 SHA-256 指纹校验及 `appStateChange`/`networkStatusChange` `since_seq` 续传联动。
  - [ ] `T-W18-1-4`：更新/新增单测覆盖 `packages/client-core/tests/mobile-companion.test.ts [NEW]`、`apps/mobile`、`apps/mobile-native/tests/native-bridge.test.ts`、`mobile-companion-pwa.test.tsx` 与 `mobile-390-audit.test.tsx`，验证 390px 视口、离线 FIFO、423 生物识别锁屏拦截与 `FleetMobile` 零写操作。
  - [ ] `T-W18-1-5`（门禁与证据）：执行 `bun run --cwd apps/mobile test && bun test packages/client-core/tests/mobile-companion.test.ts apps/mobile-native/tests/native-bridge.test.ts && bun run --cwd apps/web test:unit tests/unit/mobile-companion-pwa.test.tsx tests/unit/mobile-390-audit.test.tsx && node scripts/check-ui-selectors.mjs && node scripts/run-verification.mjs`，确认 `summary.json` `"status": "passed"`。

---

## W18-2a 服务端 / 节点 / Mock `dev-host` 外置（`worktree` / `gitx` / `AcpTeamShowcaseMock`）

- **前置依赖**：`W16-1`、`W16-4b`、`W17-3`、`W17-4b`（Wave 17 阶段门禁）。
- **`LARES_WRITE_SCOPE`**（16 路径）：
  - `packages/contracts/src/index.ts`
  - `server/src/extensions/capability-gate.ts` `[NEW]`
  - `server/src/runtime/worktree.ts`
  - `server/src/team-playbooks.ts`
  - `server/src/http/server.ts`
  - `node/internal/gitx/gitx.go`
  - `node/internal/gitx/gitx_test.go`
  - `node/internal/server/server.go`
  - `node/internal/server/server_test.go`
  - `node/cmd/lares-node/main.go`
  - `packages/api-mocks/src/acp-team-showcase-mock.ts`
  - `packages/api-mocks/src/personal-assistant-mock.ts`
  - `packages/api-mocks/src/index.ts`
  - `server/tests/dev-host-isolation.test.ts` `[NEW]`
  - `server/tests/worktree-checkpoints.test.ts`
  - `server/tests/cli-mcp-playbooks.test.ts`
- **任务项**：
  - [ ] `T-W18-2a-1`：在 `packages/contracts/src/index.ts` 增加 `ExtensionCapabilityFlags` / `ExtensionDisabledErrorBody`（`dev_host_git`、`dev_host_worktree` 等增量布尔位，向后兼容已有 `features`）；新建 `server/src/extensions/capability-gate.ts [NEW]` 解析 `LARES_ENABLE_DEV_HOST` 等开关并统一签发 `501 extension_disabled`。
  - [ ] `T-W18-2a-2`：改造 `server/src/runtime/worktree.ts` 与 `server/src/team-playbooks.ts`，将 worktree 写操作与研发专用剧本隔离在 `dev_host_worktree` 能力开关后，同时保留全部既有导出类型与通用剧本以保证 `persistence.ts`、`cli.ts`、`mcp.ts`、`core.ts`、`brief/*`、`routines/orchestrator.ts` 与 `teams/*` 调用方零编译破坏。
  - [ ] `T-W18-2a-3`：在 `node/cmd/lares-node/main.go` 与 `node/internal/server/server.go:101` 将 `gitx`（`"worktree"`, `"git.bundle"`, `"git.diff"`）绑定至可选 `dev_host_git` 开关（默认 `false`），关闭时 `Hello.Capabilities` 不通告且 `gitx` RPC 返回 `CodeUnsupported`，保持零监听端口。
  - [ ] `T-W18-2a-4`：在 `packages/api-mocks/src/index.ts:50,93` 与 `personal-assistant-mock.ts` 解耦 `acp-team-showcase-mock.ts`，仅在请求 `'acp_team_showcase'` 或 `loadDevHostMocks()` 时按需加载。
  - [ ] `T-W18-2a-5`（测试与门禁）：新增 `server/tests/dev-host-isolation.test.ts [NEW]`，执行 `(cd node && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...) && bun run typecheck && bun run test:server && node scripts/run-verification.mjs`（**严禁 `-race`**），确认 `summary.json` `"status": "passed"`。

---

## W18-2b Web `GitDiffPane` `dev-host` 外置与机群宿主门控

- **前置依赖**：`W18-2a`。
- **`LARES_WRITE_SCOPE`**（6 路径）：
  - `apps/web/src/lib/extension-gate.ts` `[NEW]`
  - `apps/web/src/pages/fleet/GitDiffPane.tsx`
  - `apps/web/src/pages/fleet/WorkspaceDeck.tsx`
  - `apps/web/src/pages/fleet/FleetPaneWorkbench.tsx`
  - `apps/web/tests/unit/git-diff-pane.test.tsx`
  - `apps/web/tests/unit/fleet-extension-gate.test.tsx` `[NEW]`
- **任务项**：
  - [ ] `T-W18-2b-1`：新建 `apps/web/src/lib/extension-gate.ts [NEW]` 读取 `WorkbenchContext` `capabilities.features` 判定扩展开关状态（兼容 `dev_host_git` 与 `worktrees`）。
  - [ ] `T-W18-2b-2`：将 `apps/web/src/pages/fleet/WorkspaceDeck.tsx:23,154,183-196` 与 `FleetPaneWorkbench.tsx:13,189-195` 中的 `GitDiffPane` 改为基于 `dev_host_git` 开关与 `React.lazy` 的动态加载；关闭时隐藏/禁用改动页签并呈现优雅降级视图，禁止引入任何禁用重型编辑器壳。
  - [ ] `T-W18-2b-3`（测试与门禁）：更新 `git-diff-pane.test.tsx` 并新增 `fleet-extension-gate.test.tsx [NEW]` 验证关闭态降级与开启态功能；执行 `bun run --cwd apps/web test:unit tests/unit/git-diff-pane.test.tsx tests/unit/fleet-extension-gate.test.tsx && node scripts/check-ui-selectors.mjs && node scripts/run-verification.mjs`，确认 `summary.json` `"status": "passed"`。

---

## W18-3a Server 垂直行业域外置（`commerce` / `media` / `scenarios`）

- **前置依赖**：`W16-4b`、`W17-3`、`W17-4a`、`W17-4b`、`W18-2a`（与 `W17-4a` 串行修改 `office-bridge.ts` 与 `http/server.ts`，与 `W18-2a` 串行修改 `capability-gate.ts` 与 `http/server.ts`）。
- **`LARES_WRITE_SCOPE`**（23 路径）：
  - `server/src/extensions/capability-gate.ts`
  - `server/src/commerce/index.ts`
  - `server/src/commerce/service.ts`
  - `server/src/commerce/store.ts`
  - `server/src/media/index.ts`
  - `server/src/scenarios/index.ts`
  - `server/src/http/server.ts`
  - `server/src/cli.ts`
  - `server/src/mcp.ts`
  - `server/src/main.ts`
  - `server/src/db/schema.ts`
  - `server/src/office-bridge.ts`
  - `server/src/onboarding/routes.ts`
  - `server/src/runtime/native-tools.ts`
  - `server/src/demo-live.ts`
  - `server/src/panes/index.ts`
  - `server/tests/vertical-extension-isolation.test.ts` `[NEW]`
  - `server/tests/commerce-v4.test.ts`
  - `server/tests/media-v4.test.ts`
  - `server/tests/scenarios-v4.test.ts`
  - `server/tests/panes-v4.test.ts`
  - `server/tests/cli-mcp-v4.test.ts`
  - `server/tests/headless-routes-and-readyz.test.ts`
- **任务项**：
  - [ ] `T-W18-3a-1`：将 `server/src/commerce/`、`server/src/media/`、`server/src/scenarios/` 挂载在 `vertical_commerce`、`vertical_media`、`vertical_scenarios` 门控开关（`LARES_ENABLE_VERTICAL_EXTENSIONS`）之后；`server/src/extensions/capability-gate.ts` 中的 `resolveExtensionFlagsFromEnv()` MUST 遵循 `yeisme-evolutionary-change-policy` 接受 `W16-4b` 引入的 `LARES_ENABLE_VERTICAL_MODULES` 作为 `LARES_ENABLE_VERTICAL_EXTENSIONS` 的向后兼容回退别名；关闭时 `http/server.ts:1485-1492`、`cli.ts` 与 `mcp.ts` 均 Fail-Closed 返回结构化 `extension_disabled`（HTTP `501`）。
  - [ ] `T-W18-3a-2`：逐一接入全部 7 个直接静态调用方门面控制：`main.ts:22`、`db/schema.ts:379`（保持 Schema 向后兼容，保留 `server/src/commerce/schema.ts`）、`office-bridge.ts:19`、`onboarding/routes.ts:4,825,968,1010`（`/v1/aigora/media/*`）、`runtime/native-tools.ts:9`、`demo-live.ts:5`、`panes/index.ts:5-8`，确保默认关闭时核心控制面、通用会话与 `/readyz` 零错误。
  - [ ] `T-W18-3a-3`：新增 `server/tests/vertical-extension-isolation.test.ts [NEW]` 覆盖开启/关闭双态、`LARES_ENABLE_VERTICAL_MODULES` 回退别名兼容、CLI/MCP/HTTP `501 extension_disabled` 与 7 调用方安全降级，并同步更新 `commerce-v4.test.ts`、`media-v4.test.ts`、`scenarios-v4.test.ts`、`panes-v4.test.ts`（显式覆盖 `commerceHub` 与 `scenarioServiceFor` 能力门控行为）、`cli-mcp-v4.test.ts`、`headless-routes-and-readyz.test.ts`。
  - [ ] `T-W18-3a-4`（门禁与证据）：执行 `bun run typecheck && bun run test:server && node scripts/run-verification.mjs`，确认 `summary.json` `"status": "passed"`。

---

## W18-3b Web 重视觉与垂直插件外置（`OfficeScene` / `photos` / `spatial` / `market` / `media`）

- **前置依赖**：`W16-4b`、`W17-4b`、`W18-2b`（须先创建 `apps/web/src/lib/extension-gate.ts [NEW]`）、`W18-3a`。
- **`LARES_WRITE_SCOPE`**（42 路径，严格 `<= 50` 路径上限）：
  - `apps/web/src/lib/extension-gate.ts`
  - `apps/web/src/lib/iso-scene.ts`
  - `apps/web/src/pages/audit/OfficeScene.tsx`
  - `apps/web/src/pages/audit/AuditPage.tsx`
  - `apps/web/src/pages/bots/TeamInspector.tsx`
  - `apps/web/src/pages/bots/BotsPage.tsx`
  - `apps/web/src/pages/bots/BotChat.tsx`
  - `apps/web/src/components/ThreadComposer.tsx`
  - `apps/web/src/components/bots/InlineMediaCard.tsx`
  - `apps/web/src/pages/auth/AigoraOAuthCallbackPage.tsx`
  - `apps/web/src/pages/library/AssetPreview.tsx`
  - `apps/web/src/pages/library/AssetsBrowser.tsx`
  - `apps/web/src/pages/library/AssetResults.tsx`
  - `apps/web/src/pages/library/AssetRows.tsx`
  - `apps/web/src/pages/library/photos/photo-helpers.ts`
  - `apps/web/src/pages/library/photos/PhotosLightbox.tsx`
  - `apps/web/src/pages/library/photos/PhotosTimelineBar.tsx`
  - `apps/web/src/pages/library/photos/PhotosWallView.tsx`
  - `apps/web/src/pages/library/photos/SmartMemoriesStrip.tsx`
  - `apps/web/src/pages/library/spatial/AssetGapSlider.tsx`
  - `apps/web/src/pages/library/spatial/gap-style.ts`
  - `apps/web/src/pages/library/spatial/HeroZoomPortal.tsx`
  - `apps/web/src/pages/library/spatial/InfiniteAssetCanvas.tsx`
  - `apps/web/src/pages/library/spatial/JustifiedAssetView.tsx`
  - `apps/web/src/pages/library/spatial/spatial-layout-client.ts`
  - `apps/web/src/pages/library/spatial/spatial-layout.worker.ts`
  - `apps/web/src/pages/library/spatial/useSpatialAssets.ts`
  - `apps/web/src/pages/library/spatial/WaterfallAssetView.tsx`
  - `apps/web/src/components/market/catalog-filter.ts`
  - `apps/web/src/components/market/ManifestSeal.tsx`
  - `apps/web/src/components/market/MarketSummonDrawer.tsx`
  - `apps/web/src/components/market/OfferFields.tsx`
  - `apps/web/src/components/market/PackOfferDialog.tsx`
  - `apps/web/src/components/market/TryoutDrawer.tsx`
  - `apps/web/src/components/media/aigora-media-api.ts`
  - `apps/web/src/components/media/AigoraMediaStudio.tsx`
  - `apps/web/tests/unit/spatial-canvas.test.tsx`
  - `apps/web/tests/unit/bots-persona-market.test.ts`
  - `apps/web/tests/unit/aigora-studio-voice-oauth.test.tsx`
  - `apps/web/tests/unit/w5-library-apple-photos.test.tsx`
  - `apps/web/tests/unit/vertical-extension-isolation.test.tsx` `[NEW]`
  - `apps/web/tests/e2e/bots-persona-market.spec.ts`
- **任务项**：
  - [ ] `T-W18-3b-1`：隔离 `OfficeScene.tsx` 与 `apps/web/src/lib/iso-scene.ts`（`three`），更新 `AuditPage.tsx:19` 与 `TeamInspector.tsx:8` 在 `visual_office_3d === false` 时按 2D 结构化状态摘要卡降级，确保 `vite build` 主入口 Chunk 零 `three` 字节。
  - [ ] `T-W18-3b-2`：隔离 `library/photos/`（5 文件）与 `library/spatial/`（9 文件），更新 `AssetPreview.tsx:49`、`AssetsBrowser.tsx:73-109`、`AssetResults.tsx:43-49`、`AssetRows.tsx:6` 在 `visual_gallery_spatial === false` 时安全收敛回 `?lens=registry` 视图且不加载空间画布 Worker。
  - [ ] `T-W18-3b-3`：隔离 `components/market/`（6 文件，消费者 `BotsPage.tsx:76`）与 `components/media/`（2 文件，消费者 `AssetsBrowser.tsx:91`、`AigoraOAuthCallbackPage.tsx:6`），并将 **`ThreadComposer.tsx:51`**（`transcribeAigoraAudio` 改为能力门控动态导入）、**`InlineMediaCard.tsx:75`** 与 **`BotChat.tsx:572,602`**（受 `vertical_media` 能力位保护，关闭态跳过 `/v1/media/jobs` 裸请求）一并纳入隔离边界；同步将 `apps/web/tests/e2e/bots-persona-market.spec.ts` 从 `#/market` 重锚定至 `/bots` 招人抽屉并覆盖 `vertical_commerce` 能力开关。
  - [ ] `T-W18-3b-4`（测试与门禁）：新增 `vertical-extension-isolation.test.tsx [NEW]` 并更新 4 个关联单测与 `bots-persona-market.spec.ts`；执行 `bun run build:web` 校验主入口 Chunk 无 `three`/`@pa/api-mocks`，执行 `node scripts/check-ui-selectors.mjs && bun run --cwd apps/web test:unit && node scripts/run-verification.mjs`，确认 `summary.json` `"status": "passed"`。

---

## W18-4 `App.tsx` 重定向裁剪、E2E 路由/性能锚点对齐与终态全仓加固

- **前置依赖**：`W18-1`、`W18-2a`、`W18-2b`、`W18-3a`、`W18-3b`。
- **`LARES_WRITE_SCOPE`**（12 显式路径，`<= 50`；`node/` 与 `desktop/` 仅作只读执行验证，不修改源码）：
  - `apps/web/src/App.tsx`
  - `apps/web/tests/e2e/contrast-axe.spec.ts`
  - `apps/web/tests/e2e/viewport-matrix.spec.ts`
  - `apps/web/tests/e2e/four-state.spec.ts`
  - `apps/web/tests/e2e/reduced-motion.spec.ts`
  - `apps/web/tests/e2e/workbench-fixture.ts`
  - `apps/web/tests/e2e/workbench-perf.spec.ts`
  - `apps/web/tests/e2e/lares-daily-v4.spec.ts`
  - `apps/web/tests/e2e/bots-v4-contract.spec.ts`
  - `docs/adr/0009-ia-5-plus-1-convergence.md`
  - `docs/architecture/lares-wave15-plus-production-plan.md`
  - `docs/README.md`
- **任务项**：
  - [ ] `T-W18-4-1`：按 `ADR 0009` 裁剪 `apps/web/src/App.tsx:90,112-136`，移除 `base`、`work`、`quests`、`tasks`、`routines`、`approvals`、`goals`、`stage`、`market`、`apps`、`templates`、`cockpit`、`cockpit/:thread`、`runs`、`machines`、`media`、`archive`、`audit`、`commerce`、`safety` 共 20 条重定向，仅保留 `index`/`*`/`workbench`/`dispatch`/`today` -> `/inbox`、`automation` -> `/agents?view=automation`、`runs/:ref` -> `/agents?run=:ref`、`library` -> `/assets`、`settings` -> `/system`。
  - [ ] `T-W18-4-2`：更新 `contrast-axe.spec.ts:7,9`、`viewport-matrix.spec.ts:12,14`、`four-state.spec.ts:8`、`reduced-motion.spec.ts:6`、`lares-daily-v4.spec.ts:27,47,70,114,140-142` 与 `bots-v4-contract.spec.ts:70` 路由锚点（`#/dispatch` -> `#/inbox`、`#/quests` -> `#/inbox`、`#/tasks` -> `#/agents`、`#/media` -> `#/assets?lens=gallery`、`#/quests?tab=decide` -> `#/system?section=stats`），并将 `workbench-fixture.ts:36-37` / `workbench-perf.spec.ts` 重锚定至 `/#/agents?mode=lanes` 舞台，保持 `P95_BUDGET_MS = 20`（8 路 × 2000 事件 `< 20ms`）不放松。
  - [ ] `T-W18-4-3`（文档与 ADR 同步）：同步更新 `docs/adr/0009-ia-5-plus-1-convergence.md`、`docs/architecture/lares-wave15-plus-production-plan.md` 状态标记与 `docs/README.md`，通过 `node scripts/check-docs.mjs`。
  - [ ] `T-W18-4-4`（终态静态构建与全仓证据落盘）：以只读方式分别在 `node/` 执行 `CGO_ENABLED=0 go test -count=1 ./... && go vet ./...` 并在 `desktop/` 执行 `node desktop/build.mjs --prepare && (cd desktop && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)`（**严禁 `-race`**；`node/` 与 `desktop/` 仅作为只读执行与构建验证目标，与 M1 §3.2 `W18-4` 对齐），执行 `bun run build && bun run build:desktop` 与 `bun run verify`（`node scripts/run-verification.mjs`），核对无构建产物暂存且 `temp/integration-test-runs/<run-id>/summary.json` 为 `"status": "passed"`。
