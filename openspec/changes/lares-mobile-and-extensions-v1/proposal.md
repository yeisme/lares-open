# Wave 18（P4）：移动端伴侣壳收敛、研发/垂直扩展隔离与终态全仓加固

## Why

在完成 Wave 15A/15B（P0 死残留与 `5+1` 信息架构收敛）、Wave 16（P2 控制面四栈收敛与非 Git 运行内核）和 Wave 17（P3 多用户 RBAC、Standing-Grant、预算预扣、DAG 委派与统一资产治理）后，Lares 仓库在 `origin/develop@a2afc3a` 基线上仍遗留四类 P4 生产化收口问题：

1. **移动端伴侣三层实现割裂**：`apps/mobile/`（`@pa/mobile` 5 个源文件）、`apps/mobile-native/`（Capacitor 壳配置 `webDir: '../web/dist'` 与 `native-bridge.ts`）以及 `apps/web/src/components/mobile/`（4 个组件/发件箱模块）各自维护发件箱、审批抽屉、主机状态条与配对逻辑，尚未收敛到共享的 `@pa/client-core` 与 `@pa/ui-kit` 原语之上。
2. **研发专用（`dev-host`）能力耦合在通用核心主干**：`server/src/runtime/worktree.ts`、`server/src/team-playbooks.ts` 研发剧本、`node/internal/gitx/gitx.go`、`packages/api-mocks/src/acp-team-showcase-mock.ts` 以及前端 `apps/web/src/pages/fleet/GitDiffPane.tsx` 仍直接耦合在默认通用工作台主路径中，缺少能力开关边界与对现有调用方的类型安全降级门面。
3. **垂直行业与重视觉扩展内联打包**：服务端 `server/src/{commerce,media,scenarios}/` 及其 7 个直接静态调用方（`main.ts`、`db/schema.ts`、`office-bridge.ts`、`onboarding/routes.ts`、`runtime/native-tools.ts`、`demo-live.ts`、`panes/index.ts`）与 `cli.ts`/`mcp.ts`/`http/server.ts` 仍默认无条件挂载；前端 `OfficeScene.tsx`（`three` + `lib/iso-scene.ts`）、`library/photos/`、`library/spatial/`、`components/market/`、`components/media/`（含 `ThreadComposer.tsx:51`、`InlineMediaCard.tsx:75`、`BotChat.tsx:572,602`、`AigoraOAuthCallbackPage.tsx:6`）尚未按可选插件边界彻底隔离。
4. **`App.tsx` 兼容重定向膨胀与终态门禁未对齐**：`apps/web/src/App.tsx:90,112-136` 仍保留 26 条历史重定向路由，且多条 Playwright E2E（`contrast-axe.spec.ts`、`viewport-matrix.spec.ts`、`four-state.spec.ts`、`reduced-motion.spec.ts`、`workbench-perf.spec.ts`、`lares-daily-v4.spec.ts`、`bots-v4-contract.spec.ts`、`bots-persona-market.spec.ts`）仍锚定已退场路由 `#/dispatch`、`#/quests`、`#/tasks`、`#/market`、`#/media` 与 `#/workbench`（`workbench-shell`），需要在裁剪重定向表及外置垂直域时同步重新锚定并完成 `CGO_ENABLED=0` 全仓构建与 `< 20ms` 帧预算最终加固。

## What Changes

本变更引入 4 项新增能力（`specs/` 下均采用 `## ADDED Requirements`），按 Wave 18（`W18-1`、`W18-2a`、`W18-2b`、`W18-3a`、`W18-3b`、`W18-4`）分波次演进：

1. **`mobile-companion-convergence`（`W18-1`）**：
   - 将移动端离线指令队列、幂等键生成、`since_seq` 恢复游标与 E2EE 配对状态机收敛至 `packages/client-core/src/mobile-companion.ts [NEW]` 与 `packages/client-core/src/mobile-outbox.ts [NEW]`。
   - 将共享移动端交互组件（`MobileApprovalSheet`、`MobileHostBanner`、`MobileFleetReadOnlyCard`）收敛至 `packages/ui-kit/src/mobile-companion.tsx [NEW]`，并在 `apps/web/src/components/mobile/index.ts` 与 `apps/mobile/src/index.ts` 保持兼容重导出。
   - 打通 `apps/mobile-native/` 基于 `apps/web/dist` 的 Capacitor 构建联动、APNs/FCM + Web Push 注册、生物识别 `HTTP 423` 解锁、E2EE 二维码 SHA-256 指纹校验以及 `appStateChange`/`networkStatusChange` `since_seq` 续传；保持 `FleetMobile` 严格只读（「只看，不操作」）。
2. **`dev-host-isolation`（`W18-2a`, `W18-2b`）**：
   - 在 `@pa/contracts` 显式声明扩展能力位（`LaresExtensionRegistry` / `ExtensionCapabilityFlags`：`dev_host_git`、`dev_host_worktree` 等），新增 `server/src/extensions/capability-gate.ts [NEW]` 统一承载服务端能力门控与结构化 `extension_disabled` 错误响应。
   - 将 `server/src/runtime/worktree.ts`、`server/src/team-playbooks.ts` 研发剧本、`node/internal/gitx/gitx.go`（`dev_host_git`）、`packages/api-mocks/src/acp-team-showcase-mock.ts` 外置到显式 `dev-host` 扩展边界，同时在原导出文件保留向后兼容的类型与门控门面，保证既有 15+ 服务端调用方零编译破坏。
   - 将 `apps/web/src/pages/fleet/GitDiffPane.tsx` 按 `dev-host` 能力位按需加载，并在 `WorkspaceDeck.tsx:184` 与 `FleetPaneWorkbench.tsx:192` 提供关闭态优雅降级。
3. **`vertical-extension-isolation`（`W18-3a`, `W18-3b`）**：
   - 将 `server/src/{commerce,media,scenarios}/` 及其 7 个静态调用方（`main.ts:22`、`db/schema.ts:379`、`office-bridge.ts:19`、`onboarding/routes.ts:4`、`runtime/native-tools.ts:9`、`demo-live.ts:5`、`panes/index.ts:5-8`）与 `cli.ts`/`mcp.ts`/`http/server.ts` 挂载在 `vertical_commerce`、`vertical_media`、`vertical_scenarios` 扩展门控之后，未启用时 Fail-Closed 返回结构化 `extension_disabled`（HTTP `501` / CLI & MCP 结构化错误）。
   - 将前端 `OfficeScene.tsx`（`three` + `lib/iso-scene.ts`）、`library/photos/`、`library/spatial/`、`components/market/`、`components/media/`（同步覆蓋 `ThreadComposer.tsx:51` `transcribeAigoraAudio`、`InlineMediaCard.tsx:75`、`BotChat.tsx:572,602` `/v1/media/jobs` 与 `AigoraOAuthCallbackPage.tsx:6`）抽离至懒加载与能力门控边界（含 `apps/web/src/lib/extension-gate.ts [NEW]`），确保关闭态下主入口 Chunk 零 `three` 字节且无未门控 `/v1/media/jobs` 裸请求。
4. **`final-route-pruning-and-hardening`（`W18-4`）**：
   - 按 [ADR 0009](../../docs/adr/0009-ia-5-plus-1-convergence.md) 从 `apps/web/src/App.tsx:90,112-136` 移除 20 条已退场重定向（`base`、`work`、`quests`、`tasks`、`routines`、`approvals`、`goals`、`stage`、`market`、`apps`、`templates`、`cockpit`、`cockpit/:thread`、`runs`、`machines`、`media`、`archive`、`audit`、`commerce`、`safety`），仅保留 7 条高价值外部书签重定向（`index`/`*`、`workbench`/`dispatch`/`today` -> `/inbox`、`automation` -> `/agents?view=automation`、`runs/:ref` -> `/agents?run=:ref`、`library` -> `/assets`、`settings` -> `/system`）。
   - 将 `contrast-axe.spec.ts`、`viewport-matrix.spec.ts`、`four-state.spec.ts`、`reduced-motion.spec.ts`、`workbench-fixture.ts` / `workbench-perf.spec.ts`、`lares-daily-v4.spec.ts` 与 `bots-v4-contract.spec.ts` 重新锚定至现行 `5+1` 路由与舞台测试锚点（`bots-persona-market.spec.ts` 在 `W18-3b` 重锚定至 `/bots` 招人抽屉 + `vertical_commerce` 开关），严格保持 `P95_BUDGET_MS = 20`（8 路 × 2000 事件 `< 20ms`），并完成 `node` + `desktop`（`CGO_ENABLED=0`）构建与全仓 `bun run verify`。

| 受影响面 | 演进分类 | 兼容策略 |
|---|---|---|
| `@pa/client-core` & `@pa/ui-kit` 移动端导出 | additive | 新增共享抽象并在 `apps/web/src/components/mobile/index.ts` 与 `apps/mobile/src/index.ts` 保留重导出 |
| `@pa/contracts` 扩展能力位 (`ExtensionCapabilityFlags`) | additive | 在 `CapabilitiesSummary.features` 增量扩展可选布尔能力位，默认兼容已有字段 |
| `server/src/runtime/worktree.ts` / `team-playbooks.ts` / `gitx` | capability-gated | 关闭 `dev-host` 时保留类型导出并返回结构化 `extension_disabled`（`501`），核心 Team/Run 不阻塞 |
| `server/src/{commerce,media,scenarios}/` 与 `cli`/`mcp`/`http` | capability-gated | 7 个静态调用方经能力门面调用，默认关闭返回 `extension_disabled` |
| `apps/web` `OfficeScene` / `photos` / `spatial` / `market` / `media` / `GitDiffPane` | capability-gated + lazy | 按能力开关与 `React.lazy` 隔离；关闭时提供 2D/注册表/核心表单降级，主包零 `three` |
| `apps/web/src/App.tsx` 20 条遗留重定向移除 | breaking (`ADR 0009` P4 计划退场) | 已在 `ADR 0009` 公告并历经 Wave 15–17 过渡期；保留 7 条高价值书签重定向 |

## Dependencies

- **前置 OpenSpec 变更**：
  - `lares-wave15-closeout-and-herdr-bridge-v1`（完成 Wave 15A/15B P0 路由清理、`5+1` IA 落地、`@pa/api-client` / `@pa/api-mocks` 与 `gitx` 能力标记）
  - `lares-control-plane-convergence-v1`（完成 Wave 16 P2 非 Git `ExecutionLease`、`core.ts` 拆分、`TriggerDispatcher`、`ChannelGateway`、`AgentTeam` 去研发化与后端垂直特性开关雏形）
  - `lares-production-governance-v1`（完成 Wave 17 P3 Workspace RBAC、Standing-Grant `top_level_only`、`deviceLocked` 锁屏脱敏、预算预扣、DAG 委派与统一资产治理）
- **架构真源**：
  - `docs/architecture/lares-wave15-plus-production-plan.md`（§1.2 P4-01..P4-04、§2.1 #8、§3.1–§3.4）
  - `docs/adr/0009-ia-5-plus-1-convergence.md`（§"App.tsx 兼容别名与 P4 裁剪计划"）

## Non-goals

- **严禁运行 `-race` 竞态检测**：所有 Go 节点与桌面端构建及测试一律使用 `CGO_ENABLED=0 go test -count=1 ./...` 与 `go vet ./...`，禁止任何可执行的 race 检测命令。
- **严禁引入禁用重型编辑器壳**：不引入 Monaco、CodeMirror、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；`GitDiffPane` 仅提供只读 diff 审阅与本机 IDE 拉起，`@xterm/xterm` 仅允许在 `apps/web/src/pages/fleet/` 按需懒加载且必须保留 `TerminalView.tsx` 栅格逃生口。
- **严禁破坏 `lares-node` 零监听端口不变量**：`node/` 仅通过 stdio NDJSON（`lares.node.v1`）通信，`dev_host_git` 外置不引入任何监听端口。
- **严禁在 `FleetMobile` 暴露写操作**：移动端机群面板严格维持只读（「只看，不操作」），禁止下发终端输入、派发任务或迁移线程。
- **严禁裸删被其他模块静态引用的服务端导出**：`worktree.ts`、`team-playbooks.ts`、`commerce/`、`media/`、`scenarios/` 的下线隔离必须保留向后兼容的能力门控门面，直至后续独立的废弃窗口完成。
- **严禁跳过 UI 样式与文档门禁**：所有前端改动必须通过 `scripts/check-ui-selectors.mjs`（零裸 CSS 选择器、零硬编码 hex 颜色），且所有构建产物不得暂存至 Git。

## Owner and boundary

Owner 为 **`agent/lares`**，跨包与端到端写域严格按 `scripts/check-staged.mjs` 单次提交 `<= 50` 路径上限拆分为 7 个阶段：

| 子 PR | 交付目标 | `LARES_WRITE_SCOPE` 写域前缀 / 显式文件 | 预估路径数 |
|---|---|---|---|
| **W18-0** | OpenSpec 规格冻结（本变更文档） | `openspec/changes/lares-mobile-and-extensions-v1/` | 8 |
| **W18-1** | 移动端伴侣壳收敛（PWA + Capacitor + `@pa/mobile` + `@pa/client-core` + `@pa/ui-kit`） | `packages/client-core/src/{index.ts,mobile-companion.ts [NEW],mobile-outbox.ts [NEW]}`, `packages/client-core/tests/mobile-companion.test.ts [NEW]`, `packages/ui-kit/src/{index.ts,mobile-companion.tsx [NEW],design-system.test.tsx}`, `apps/mobile/src/{index.ts,MobileCompanionApp.tsx,FleetMobile.tsx,SocialWorkOsMobile.tsx,e2ee-pairing.ts}`, `apps/mobile/tests/{fleet-mobile,mobile-companion,social-workos-mobile}.test.tsx`, `apps/mobile-native/{capacitor.config.ts,src/native-bridge.ts,tests/native-bridge.test.ts}`, `apps/web/src/components/mobile/{index.ts,offline-outbox.ts,MobileApprovalSheet.tsx,MobileHostBanner.tsx}`, `apps/web/src/app-shell/AppShell.tsx`, `apps/web/public/{manifest.webmanifest,sw.js}`, `apps/web/tests/unit/{mobile-companion-pwa.test.tsx,mobile-390-audit.test.tsx}` | 27 |
| **W18-2a** | 服务端/节点/Mock `dev-host` 外置（`worktree` / `gitx` / `AcpTeamShowcaseMock`） | `packages/contracts/src/index.ts`, `server/src/extensions/capability-gate.ts [NEW]`, `server/src/runtime/worktree.ts`, `server/src/team-playbooks.ts`, `server/src/http/server.ts`, `node/internal/gitx/{gitx.go,gitx_test.go}`, `node/internal/server/{server.go,server_test.go}`, `node/cmd/lares-node/main.go`, `packages/api-mocks/src/{acp-team-showcase-mock.ts,personal-assistant-mock.ts,index.ts}`, `server/tests/{dev-host-isolation.test.ts [NEW],worktree-checkpoints.test.ts,cli-mcp-playbooks.test.ts}` | 16 |
| **W18-2b** | Web `GitDiffPane` `dev-host` 外置与机群宿主门控 | `apps/web/src/lib/extension-gate.ts [NEW]`, `apps/web/src/pages/fleet/{GitDiffPane.tsx,WorkspaceDeck.tsx,FleetPaneWorkbench.tsx}`, `apps/web/tests/unit/{git-diff-pane.test.tsx,fleet-extension-gate.test.tsx [NEW]}` | 6 |
| **W18-3a** | Server 垂直行业域外置（`commerce` / `media` / `scenarios`） | `server/src/extensions/capability-gate.ts`, `server/src/commerce/{index.ts,service.ts,store.ts}`, `server/src/media/index.ts`, `server/src/scenarios/index.ts`, `server/src/{cli.ts,mcp.ts,main.ts,office-bridge.ts,demo-live.ts}`, `server/src/http/server.ts`, `server/src/db/schema.ts`, `server/src/onboarding/routes.ts`, `server/src/runtime/native-tools.ts`, `server/src/panes/index.ts`, `server/tests/{vertical-extension-isolation.test.ts [NEW],commerce-v4.test.ts,media-v4.test.ts,scenarios-v4.test.ts,panes-v4.test.ts,cli-mcp-v4.test.ts,headless-routes-and-readyz.test.ts}` | 23 |
| **W18-3b** | Web 重视觉与垂直插件外置（`OfficeScene` / `photos` / `spatial` / `market` / `media` + 3 处散落媒体调用） | `apps/web/src/lib/{extension-gate.ts,iso-scene.ts}`, `apps/web/src/pages/audit/{OfficeScene.tsx,AuditPage.tsx}`, `apps/web/src/pages/bots/{TeamInspector.tsx,BotsPage.tsx,BotChat.tsx}`, `apps/web/src/components/{ThreadComposer.tsx,bots/InlineMediaCard.tsx}`, `apps/web/src/pages/auth/AigoraOAuthCallbackPage.tsx`, `apps/web/src/pages/library/{AssetPreview.tsx,AssetsBrowser.tsx,AssetResults.tsx,AssetRows.tsx}`, `apps/web/src/pages/library/photos/{photo-helpers.ts,PhotosLightbox.tsx,PhotosTimelineBar.tsx,PhotosWallView.tsx,SmartMemoriesStrip.tsx}`, `apps/web/src/pages/library/spatial/{AssetGapSlider.tsx,gap-style.ts,HeroZoomPortal.tsx,InfiniteAssetCanvas.tsx,JustifiedAssetView.tsx,spatial-layout-client.ts,spatial-layout.worker.ts,useSpatialAssets.ts,WaterfallAssetView.tsx}`, `apps/web/src/components/market/{catalog-filter.ts,ManifestSeal.tsx,MarketSummonDrawer.tsx,OfferFields.tsx,PackOfferDialog.tsx,TryoutDrawer.tsx}`, `apps/web/src/components/media/{aigora-media-api.ts,AigoraMediaStudio.tsx}`, `apps/web/tests/unit/{spatial-canvas.test.tsx,bots-persona-market.test.ts,aigora-studio-voice-oauth.test.tsx,w5-library-apple-photos.test.tsx,vertical-extension-isolation.test.tsx [NEW]}`, `apps/web/tests/e2e/bots-persona-market.spec.ts` | 42 |
| **W18-4** | `App.tsx` 重定向裁剪、E2E 路由/性能锚点对齐与终态全仓加固 | `apps/web/src/App.tsx`, `apps/web/tests/e2e/{contrast-axe.spec.ts,viewport-matrix.spec.ts,four-state.spec.ts,reduced-motion.spec.ts,workbench-fixture.ts,workbench-perf.spec.ts,lares-daily-v4.spec.ts,bots-v4-contract.spec.ts}`, `docs/adr/0009-ia-5-plus-1-convergence.md`, `docs/architecture/lares-wave15-plus-production-plan.md`, `docs/README.md` | 12 |

> 注（`W18-4` 写域与执行验证边界）：`W18-4` 的 `LARES_WRITE_SCOPE` 与 M1 §3.2 完全一致，严格限定为上表 12 个显式路径（`<= 50`），不含 `node/**` 或 `desktop/**` 源码写域；`node/` 与 `desktop/` 仅作为只读执行与构建验证目标（`CGO_ENABLED=0`，`desktop/` 测试前须先执行 `node desktop/build.mjs --prepare`）。此外，`W18-2a` 与 `W18-3a` 严格遵守 `Wave 17 -> Wave 18` 阶段门禁（依赖 `W17-3`、`W17-4b`），`W18-3b` 消费 `W18-2b` 新建的 `apps/web/src/lib/extension-gate.ts [NEW]`，故 `W18-2b` 为 `W18-3b` 显式前置依赖。

## Compatibility & Rollback

1. **环境变量与运行时能力开关回滚**：
   - 控制面提供显式环境变量覆盖（默认通用核心模式下全关）：`LARES_ENABLE_DEV_HOST=1`（开启 `dev_host_git` / `dev_host_worktree`）、`LARES_ENABLE_VERTICAL_EXTENSIONS=1`（向后兼容 `W16-4b` 引入的 `LARES_ENABLE_VERTICAL_MODULES` 作为回退别名；或细粒度 `LARES_ENABLE_COMMERCE=1`、`LARES_ENABLE_MEDIA=1`、`LARES_ENABLE_SCENARIOS=1`）。若生产环境需要恢复某垂直插件或研发主机能力，无需回退代码发布，直接开启对应开关即可热恢复原路由与 MCP/CLI 动作。
   - 节点侧 `lares-node` 通过命令行/配置能力开关控制 `dev_host_git` 声明与 `gitx` 处理器激活，回滚只需启用能力标志即可恢复 `"worktree", "git.bundle", "git.diff"` 能力通告。
2. **前端包收敛与兼容门面**：
   - `apps/web/src/components/mobile/index.ts` 与 `apps/mobile/src/index.ts` 在收敛至 `@pa/client-core` + `@pa/ui-kit` 后仍保留公开符号重导出，确保外部单元测试与渐进调用方零破坏；回滚时只需将实现切回本地模块而无需改动上层页面签名。
   - `OfficeScene`（`three`）、`photos/`、`spatial/`、`GitDiffPane`、`components/market/`、`components/media/` 均保留静态开关与 `React.lazy` 边界，单点回归可通过能力开关瞬间降级至 2D/注册表/只读摘要视图。
3. **`App.tsx` 书签回退保护**：
   - 本变更遵循 [ADR 0009](../../docs/adr/0009-ia-5-plus-1-convergence.md) 保留 7 条高价值外部书签兼容重定向（`workbench`、`dispatch`、`today`、`automation`、`runs/:ref`、`library`、`settings`），仅移除已在 Wave 15–17 完成内部引用的 20 条死重定向。如某用户强依赖特定历史深链，可在 `App.tsx` 单行加回 `<Redirect>`，零后端与数据库风险。
