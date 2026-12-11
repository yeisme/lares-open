status: frozen
owner: agent/lares
updated: 2026-12-06
openspec: openspec/changes/lares-wave15-closeout-and-herdr-bridge-v1, openspec/changes/lares-control-plane-convergence-v1, openspec/changes/lares-production-governance-v1, openspec/changes/lares-mobile-and-extensions-v1

# Lares Wave 15+ 生产级演进方案与分波次实施排期

> **文档定位**：本文基于 `origin/develop@a2afc3a`（已合入 PR #76 `6ffde77` 五篇架构基线及 Wave 14 PR #77–#79 首批落地成果），对照 [全仓冗余清理与分期实施路线图（R3）](./lares-cleanup-and-production-roadmap.md) 的剩余 P0–P4 项，给出 Wave 15+ 四大方向（R1）的产品与技术架构细化方案及严格受控的分波次实施排期（R2）。
> **实施边界与增量标记**：本文档自身仅更新 `docs/` 规格体系；正文中所有在 `origin/develop@a2afc3a` 尚不存在的目标新增文件与目录均显式标注 **`[NEW]`**，已存在路径与行号均经源码实证核验。全流程严格遵守 `/Users/yeisme/workspace/lares/AGENTS.md` 八项硬性不变量及 [ADR 0009](../adr/0009-ia-5-plus-1-convergence.md)。

---

## 1. `origin/develop@a2afc3a` 基线核验与 Wave 14 差量矩阵

### 1.1 Wave 14 已合入成果与基线事实纠偏

在 `PR #76`（`6ffde77`）确立五文档规划基线后，Wave 14 连续合入 3 个 PR，完成了 P0/P1 中的三个局部切片：

1. **PR #77（`c396861`：Connectors v2 与 `GlobalBotDock` 清理）**：
   - 删除死组件 `apps/web/src/components/bots/GlobalBotDock.tsx`（-333 行）并清理 `w5-rich-select-and-bot-dnd.test.tsx`。
   - 新增 `packages/contracts/src/connectors-v2.ts`（389 行，`lares.connector.v2` 契约）并在 `packages/contracts/src/index.ts:2298` 导出。
   - 新增 `packages/api-mocks/src/connectors-mock.ts`（874 行，`MockConnectorsTransport`，覆盖 11 个场景 ID）及 `packages/api-mocks/tests/connectors-mock.test.ts`。
   - 重写 `apps/web/src/pages/connectors/ConnectorsPage.tsx`，拆除 `defaultCatalogRecords()` 假列表与 `.catch(() => undefined)` 静默吞错，非 `?mode=mock` 失败渲染 Fail-Closed `<ErrorState>`，`?mode=mock` 按需懒加载 `@pa/api-mocks`，并新增 `w14-connectors-failclosed.test.tsx`。
2. **PR #78（`81042fd`：Composer 三层斜杠引擎收口）**：
   - 升级 L1 `packages/ui-kit/src/composer/PromptComposer.tsx`（新增 `layoutVariant?: 'full' | 'compact' | 'floating'`、`elicitationSlot`、`PromptComposerHandle` 及 `onValueChange`）。
   - 新增 L2 `apps/web/src/components/composer/useComposerSession.ts`（272 行），实现 Fail-Closed `resolveSlashInput`、`suggestCommands` 与 `detectLaresAssetUris`。
   - 更新 `ThreadComposer.tsx`（移除 `dense` 死分支）、`ComposerToolbar.tsx`（挂载 `picker` 修复 `/attach`）、`CenteredAgentBar.tsx`（接入 `resolveSlashInput` 阻止 `/plan`/`/draft`/`/new`/`/status` 泄露为纯聊天）及 `w14-composer-unification.test.tsx`。
3. **PR #79（`a2afc3a`：`LibraryPage` 资产注册表视角与 `ViewPopover` 收口）**：
   - `/assets` 默认切换至 Agent Asset Registry 视图（`agent-registry.ts`、`RegistryList.tsx`），将 `photos/` 与 `spatial/` 隔离在 `?lens=gallery`。
   - 消除 `LibraryTopBar.tsx` 与 `AssetsBrowser.tsx` 间 `assets-toggle-tree` / `assets-toggle-preview` `data-testid` 碰撞。
   - 将 `ViewPopover.tsx` 升级为 Radix `Popover + Portal` 并通过 `asset-sort.ts` 同步 URL `?sort=&dir=`；将 `LibrarySidebar.tsx` 接入 `treeCollapsed`（`inert` + `aria-hidden`），并新增 `w14-library-polish.test.tsx`。

**针对 `origin/develop@a2afc3a` 的关键现实纠偏（全量架构与 OpenSpec 必须以此为准）**：

1. **`connectors-v2.ts` 规范健康枚举字面量对齐**：PR #77 实际合入的 `packages/contracts/src/connectors-v2.ts:21-33` 定义 `CONNECTOR_HEALTH_STATES` 为 **`['ready', 'unconfigured', 'unauthorized', 'expired_token', 'rate_limited', 'degraded', 'unreachable', 'reconcile_required', 'disabled', 'unknown']`**；R2 §3.2 / R3 §2.3 草案文本中的 `'unauthenticated'`、`'auth_expired'`、`'config_missing'`、`'degraded_partial'`、`'timeout_unreachable'`、`'empty'` 仅作为兼容映射或 `connectors-mock.ts` 场景别名保留，后续全部契约、OpenSpec 与客户端判断必须以 `connectors-v2.ts` 实际字面量为单一真源。
2. **`useComposerSession.ts` 实际目录位置纠偏**：PR #78 将共享会话引擎落盘于 **`apps/web/src/components/composer/useComposerSession.ts`**，而非 R2 §2.2/§2.4 草案所述的 `apps/web/src/features/composer/`。
3. **新核验发现的 P0 过期路由与残留注释**：除路线图 §1.2 已列出的 7 处位置外，静态核验新确认以下仍指向失效 `/workbench`、`/dispatch`、`/market` 或 `/runs/:ref` 的内部路径及残留：
   - `apps/web/src/app-shell/Hotbar.tsx:77`（`case 'inbox': return navigate('/workbench')`）
   - `apps/web/src/pages/fleet/HostManagementView.tsx:179`（仍保留引用 `GlobalBotDock` 的注释）
   - PWA 与全局通知/跳转链：`apps/web/public/manifest.webmanifest:25`（`./#/workbench`）、`apps/web/public/sw.js:87,124`（`#/workbench`）、`apps/web/src/auth/auth-client.ts:41`（`pairingLink` `#/dispatch` -> `#/inbox`）、`apps/web/src/components/office/NeedsYouStrip.tsx:45,62,87`（`/dispatch`）、`apps/web/src/components/RunReplayView.tsx:85`（`/dispatch?show=live`）、`apps/web/src/pages/bots/ThreadMoreMenu.tsx:28`（`/dispatch?show=live`）、`apps/web/src/lib/notify-center.ts:90,117,132,165,180`（`/dispatch?show=inbox`、`/quests?tab=decide`）、`apps/web/src/lib/notify.ts:11,39`（`#/dispatch`）、`apps/web/src/pages/bots/BotDialogs.tsx:795`（`/market`）、`apps/web/src/pages/bots/BotManagement.tsx:232`（`/market`）、`apps/web/src/pages/bots/BotsPage.tsx:1328,2194`（`/dispatch?show=live`、`/market?tab=wardrobe`）、`apps/web/src/components/market/MarketSummonDrawer.tsx:123`（`/market?tab=apps`）、`apps/web/src/pages/audit/DecideCards.tsx:107,185`（`/quests?tab=decide`）、`apps/web/src/pages/library/AssetHubPanel.tsx:339,345`（`/media` 与 `#/media` -> `/assets?lens=gallery`，同步更新 `work-and-assets-polish.test.tsx:414`）、`apps/web/src/pages/library/asset-actions.ts:149`（`/runs/${encodeURIComponent(one.run_ref)}`）、`apps/web/src/features/proactive/components/OutcomeReportPanel.tsx:112`（`#/runs/...`，该未挂载文件将在 `W16-2b` 删除）、`apps/web/src/app-shell/hotbar-actions.ts:34` 及 `apps/web/src/lib/{bots-route.ts:72,side-pane.ts:46,114,thread-attention.ts:112,event-cues.ts:40-41}`（仍拼接 `/runs/${ref}`；另 `event-cues.ts:36` 仍含 `#/quests?tab=decide`）。
4. **`packages/bff-client/` 磁盘残留属性**：经 `git ls-files packages/bff-client` 核验为 **0 条 Git 跟踪文件**（磁盘仅存 178 个未跟踪构建残留文件：`dist/`、`node_modules/`、`tsconfig.tsbuildinfo`），因此在 Wave 15A 执行物理清除时占 **0 个 Git 暂存路径**。
5. **目标新增模块 `[NEW]` 明确标注**：经核验以下目标目录/文件在 `origin/develop@a2afc3a` 尚未创建，下文与排期表均标为 `[NEW]`：`packages/contracts/src/asset-registry.ts [NEW]`、`packages/api-client/src/connectors-api.ts [NEW]`、`packages/api-client/src/runtime-config-api.ts [NEW]`、`packages/api-client/src/automation-api.ts [NEW]`、`packages/api-mocks/src/runtime-config-mock.ts [NEW]`、`packages/client-core/src/mobile-companion.ts [NEW]`、`packages/client-core/src/mobile-outbox.ts [NEW]`、`packages/ui-kit/src/mobile-companion.tsx [NEW]`、`server/src/audit/ [NEW]`、`server/src/triage/ [NEW]`、`server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`、`server/src/extensions/capability-gate.ts [NEW]`、`apps/web/src/lib/extension-gate.ts [NEW]`。

---

### 1.2 P0–P4 逐项基线核验与差量矩阵

#### Phase 0（P0）：安全止血、Fail-Closed 修正、死残留与协议修正

| 编号 | 事项名称 | 路线图坐标 | `a2afc3a` 状态 | 核验事实与剩余差量 | 目标波次 |
|---|---|---|---|---|---|
| **P0-01** | 下线死组件 `GlobalBotDock.tsx` | §1.2, Part 3 P0 | **部分完成（PR #77）** | 文件与测试块已在 PR #77 删除；`apps/web/src/pages/fleet/HostManagementView.tsx:179` 仍留有过期注释待清。 | Wave 15A (`W15A-1`) |
| **P0-02** | `ConnectorsPage.tsx` P0 Fail-Closed 止血 | §1.2, Part 3 P0 | **已合入（PR #77）** | `defaultCatalogRecords()` 与 `.catch(() => undefined)` 已移除，失败渲染 `<ErrorState>`；余下 9 处裸 `fetch()` 迁移归入 P1-05。 | 已完成（P1 收尾传输层） |
| **P0-03** | 物理清除 `packages/bff-client/` 构建残留 | §1.3, Part 3 P0 | **待实施** | 磁盘仍残留 178 个未跟踪文件（0 Git 跟踪文件）；Wave 15A 执行物理清除并核对 `.gitignore`。 | Wave 15A (`W15A-1`) |
| **P0-04** | 下线删除 `components/apparatus/` 死组件 | §1.2, Part 3 P0 | **待实施** | `apps/web/src/components/apparatus/`（5 个 Git 跟踪文件）与 `apparatus-stage.test.tsx` 仍在仓库中。 | Wave 15A (`W15A-1`) |
| **P0-05** | 修复 `mobile-tabs.ts` 失效 `'workbench'` 引用 | §1.2 (`mobile-tabs.ts:4,20`), Part 3 P0 | **待实施** | `PRIMARY_TAB_KEYS` 与 `MOBILE_DOCK_ORDER` 仍含 `'workbench'`，导致 `splitTabs().primary` 仅剩 3 项。 | Wave 15A (`W15A-1`) |
| **P0-06** | 清理 `ShellSidebar.tsx` 与 `Hotbar.tsx` `/workbench` 死分支 | §1.2 (`ShellSidebar.tsx:159,184`), Part 3 P0 | **待实施** | `ShellSidebar.tsx:159,184` 与新发现的 `Hotbar.tsx:77` 仍跳转 `/workbench`；连带清理 `manifest.webmanifest:25`、`sw.js:87,124`。 | Wave 15A (`W15A-1`) |
| **P0-07** | 修复 `GuidePage.tsx` 过期路由与文案 | §1.2 (`GuidePage.tsx:48-93`), Part 3 P0 | **待实施** | `:50,54,68,78,92,145,171,315` 仍链向 `#/workbench`、`#/dispatch`、`#/market`、`#/media` 与旧称「工坊」。 | Wave 15A (`W15A-1`) |
| **P0-08** | 修复 `PageHost.tsx` / `BotProfilePage.tsx` 等过期内部跳转 | §1.2 (`PageHost.tsx:71`, `BotProfilePage.tsx:90`), Part 3 P0 | **待实施** | `PageHost.tsx:71` 回退 `/dispatch`，`BotProfilePage.tsx:90` 链向 `/runs/:ref`；同步修 `auth-client.ts:41`（`#/dispatch` -> `#/inbox`）、`AssetHubPanel.tsx:339,345`（`/media`/`#/media` -> `/assets?lens=gallery`）、`NeedsYouStrip.tsx`、`RunReplayView.tsx`、`ThreadMoreMenu.tsx:28`、`notify*.ts`、`BotDialogs.tsx`、`BotManagement.tsx:232`、`BotsPage.tsx`、`MarketSummonDrawer.tsx`、`DecideCards.tsx`、`asset-actions.ts`、`OutcomeReportPanel.tsx`、`bots-route.ts`、`side-pane.ts`、`hotbar-actions.ts`、`thread-attention.ts`、`event-cues.ts`。 | Wave 15A (`W15A-1`) |
| **P0-09** | 修复 `desktop/capsule.go:107` 默认路由 | §1.5 (`desktop/`), Part 3 P0 | **待实施** | `sanitizeCapsuleRoute("")` 仍返回 `"/dispatch"`（同步更新 `desktop/capsule_test.go:254`）。 | Wave 15A (`W15A-2`) |
| **P0-10** | 修复 `node/internal/herdr/attach_unix.go:153` CLI 子命令 | §1.5 (`attach_unix.go:153`), Part 3 P0 | **待实施** | 仍执行 `"attach", "--pane", paneID`，与 `herdr 0.9.5`（`herdr agent attach <TARGET>`）不兼容，且 `raw_stream_test.go:242` 用假 Python 脚本遮掩。 | Wave 15A (`W15A-2`) |
| **P0-11** | 外部全局 Skill `-race` 覆盖声明与仓内门禁固化 | §1.5, Master Plan §4 #1 | **待实施** | 必须在仓库文档与验证指引中显式覆盖外部 `herdr-worktree-parallel-delivery` 示例中的 `-race`，统一要求 `CGO_ENABLED=0 go test -count=1 ./...`。 | Wave 15A (`W15A-2`) |

#### Phase 1（P1）：Lares/Herdr 执行解耦、契约与 Mock 迁移及 R2/5+1 IA 收敛

| 编号 | 事项名称 | 路线图坐标 | `a2afc3a` 状态 | 核验事实与剩余差量 | 目标波次 |
|---|---|---|---|---|---|
| **P1-01** | `FleetHerdrCoreClient` 持久化与下线 `SocketHerdrCoreClient` / `HerdrWorkspaceSync` | §1.4 (`main.ts:60,175-187`), Dual-Product §4.1 | **待实施** | `main.ts:60` 仍启用 `SocketHerdrCoreClient`，`:175-180` 仍跑 `startHerdrWorkspaceSync`，`core.ts:79,2390` 仍校验 `instanceof SocketHerdrCoreClient`；`FleetHerdrCoreClient` 仅使用内存 `Map` 且未挂载。 | Wave 15B (`W15B-1`) |
| **P1-02** | `node/internal/herdr/herdr.go:507-524` `Resize` 回退 `native` PTY 契约对齐 | §1.5 (`herdr.go:507-524`), Dual-Product §4.2.4 | **待实施** | `Resize()` 仍向 `pane.resize` 发送无效的 `cols`/`rows`，未与 `pty_mode="raw"`（`executor.Native` `TIOCSWINSZ`）严格分离。 | Wave 15B (`W15B-1`) |
| **P1-03** | `gitx` 能力标记 `dev_host_git` 与 `worktree` 租约解耦前置 | §1.4, §1.5 (`node/internal/gitx/`), Part 3 P1 | **待实施** | `node/internal/server/server.go:101` 仍无条件声明 `"worktree", "git.bundle", "git.diff"`；需标记为可选 `dev_host_git` 能力并为 P2 解耦铺路。 | Wave 15B (`W15B-1`) |
| **P1-04** | `@pa/contracts` 补齐 `connectors-v2.ts` 与 `asset-registry.ts [NEW]` | §1.3, R2 §1.3 & §3.2, Part 3 P1 | **部分完成（PR #77）** | `connectors-v2.ts` 已合入；`packages/contracts/src/asset-registry.ts [NEW]`（`lares.asset_registry.v1`）与 `asset-uri.ts:92` `ASSET_REF_RE` 扩展（`skl\|mem\|app\|tpl\|preset\|cpk` + `@<version_id>`）仍未落地。 | Wave 15B (`W15B-2`) |
| **P1-05** | `@pa/api-client` 补齐 `connectors-api.ts [NEW]` 与 `runtime-config-api.ts [NEW]` | §1.3, R2 §2.4 & §3.4, Part 3 P1 | **待实施** | `packages/api-client/src/` 尚无 `ConnectorsTransport`、`runtime-config-api.ts [NEW]` 及 `TransportResult<T>`；`ConnectorsPage.tsx`（9 处）与 `EngineModelConfigPopover.tsx`（6 处）仍裸 `fetch`；`WorkbenchContext.tsx:1515-1536` 仍 `return null`。 | Wave 15B (`W15B-2`, `W15B-3`) |
| **P1-06** | `@pa/api-mocks` 补齐 `connectors-mock.ts` / `runtime-config-mock.ts [NEW]` 与默认 `'agent_team_ops'` | §1.3, R2 §3.3–3.4, Part 3 P1 | **部分完成（PR #77）** | `connectors-mock.ts` 已合入；`packages/api-mocks/src/runtime-config-mock.ts [NEW]` 尚未建立，`index.ts:56` 默认仍为 `'acp_team_showcase'`，`WorkbenchContext.tsx:268` 默认 `'normal'`，`isMockRequested` 仍碎片化，`EngineModelConfigPopover.tsx:94-161` 仍内联 `MOCK_*`。 | Wave 15B (`W15B-2`, `W15B-3`) |
| **P1-07** | 新 `5+1` IA 收敛（OpenSpec + `ADR 0009` + `scenes.ts`） | §1.1, §1.2 (`scenes.ts`), Part 3 P1 | **待实施** | `ADR 0009` 由本批次（M1）建立；`apps/web/src/app-shell/scenes.ts:47-58` 仍含 6 个 `'main'` 项（`automation` 未合并入 `agents`），`App.tsx:89,137` 默认仍跳 `/bots`。 | M1 (`ADR 0009`) + Wave 15B (`W15B-4`) |
| **P1-08** | `LibraryPage` / `AssetsBrowser` R2 Step 1–2 收尾 | §1.2 (`library/`), R2 §1.4–1.5, Part 3 P1 | **部分完成（PR #79）** | PR #79 已完成 Registry 默认视图、唯一 `assets-toggle-*`、`ViewPopover` Portal + URL 排序及 `treeCollapsed`；剩余 `AssetsBrowser.tsx:204` 内存 `localFavorites`、`:1279` 重复 `assets-tag-input`、`AssetSideView.tsx:7` 1000 条 `useAssetData`、`useSpatialAssets.ts:84` 空 `content_path`、E2E `?lens=gallery` 对齐及基线 `bots-teams-group.test.tsx` 修复。 | Wave 15B (`W15B-4`) |
| **P1-09** | `PromptComposer` + `useComposerSession` 三层输入器与双模型选择器收敛 | §1.2, §1.3 (`ui-kit/src/bots.tsx:431`), R2 §2.2–2.5 | **部分完成（PR #78）** | PR #78 已完成 L1 `PromptComposer`、L2 `useComposerSession`、L3 `ThreadComposer` 去 `dense` 及 `CenteredAgentBar` Fail-Closed 斜杠拦截；剩余 `CenteredAgentBar.tsx:1106` `<textarea>` 迁移至 `<PromptComposer layoutVariant="floating" />` + `<ConfirmDialog>` + `runReconcile`、`ThreadChatView.tsx:535` 脱离 `ui-kit/src/bots.tsx:431` 旧 `Composer`、以及 `EngineModelConfigPopover` + `RuntimeModelPicker` 合并。 | Wave 15B (`W15B-3`, `W15B-4`) |
| **P1-10** | 合并 `components/todo/` 与 `components/tasks/` 双任务树 | §1.2 (`todo/` vs `tasks/`), Part 3 P1 | **待实施** | 两套各 23 文件目录并行存在（0 文件名重叠），`components/tasks/` 内 15 个文件通过 `../todo/` 相对导入、`packages/client-core/src/todo-*.ts`（3 文件）、11 个外部源码与 10 个单测仍交叉引用，共 ~62 路径需拆为 `W15B-5a` + `W15B-5b` + `W15B-6`。 | Wave 15B (`W15B-5a`, `W15B-5b`, `W15B-6`) |
| **P1-11** | 保留 `packages/dsh-plugin/` 契约消费边界并验证 | §1.3 (`packages/dsh-plugin/`) | **待实施** | 契约升级后须同步复测 `@yeisme/dsh-personal-assistant` 只读消费与 RPC 桥接不回归。 | Wave 15B (`W15B-2`) |

#### Phase 2（P2）：控制面服务端收敛与非 Git 运行内核泛化

| 编号 | 事项名称 | 路线图坐标 | `a2afc3a` 状态 | 核验事实与剩余差量 | 目标波次 |
|---|---|---|---|---|---|
| **P2-01** | 泛化非 Git `RunKernel`（`ExecutionLease` + `VerificationStrategy`）与重构 `HerdrReconcilePort` | §1.4 (`receipt-gate.ts:56-78`, `herdr-reconcile.ts`), Part 2 §2.5 #1 | **待实施** | `receipt-gate.ts:60-66` 仍强制要求 `lease?.local_dir`；`herdr-reconcile.ts:15-40` 仍依赖不存在的 `hc` 终端 `labels`。 | Wave 16 (`W16-1`) |
| **P2-02** | `RunCheckpointStore` 全量接入 `ControlPlane`（收敛 3 套 Checkpoint） | §1.4, Part 2 §2.5 #2, Part 3 P2 | **待实施** | `RunCheckpointStore`（`run-kernel/checkpoint.ts:29`）仅在 `http/server.ts:150,325` 挂载路由，尚未接入 `ControlPlane` 运行主循环与 `proactive/workflow-engine.ts` `openCheckpoint`。 | Wave 16 (`W16-1`) |
| **P2-03** | 合并 4 套调度循环为 `TriggerDispatcher` & 前端 `AutomationPage` 收口并清理 24 文件 `proactive/components/` | §1.2, §1.4, Part 2 §2.2, Part 3 P2 | **待实施** | `scheduler.ts:18-28` 仍不驱动 `TriggerScheduler`（`proactive/`）；`events/` 独立；`AutomationPage` 依赖文件 `apps/web/src/pages/automation/automation-types.ts:665-922` 存在 12 处裸 `fetch`；`apps/web/src/features/proactive/components/` 24 文件未挂载路由。 | Wave 16 (`W16-2a`, `W16-2b`) |
| **P2-04** | 合并 3 套连接器/渠道栈为 `ChannelGateway` + `ConnectorRegistry`（修复 `/v1/connectors` 混拼 & DLP）& 前端收口 | §1.2, §1.4, Part 2 §2.3, Part 3 P2 | **待实施** | `server/src/channels/connector-routes.ts:61` 仍混拼 `[...control.listConnectors(owner), ...items]`；`connectors-office/index.ts:85-89` 仍硬编码 `'not_configured'`；`channels/service.ts:5` 仍锁死仅计数；`system/` 仍含 3 套重复面板。 | Wave 16 (`W16-3`) |
| **P2-05** | 合并 3 套团队模型（`teams/` + `social/` -> `AgentTeam` + `GroupThread`）& 去研发化 `TEAM_PLAYBOOKS`/`from-playbook.ts` | §1.4, Part 3 P2 | **待实施** | `teams/` 与 `social/`（18 张 `docTable`）仍分叉；`from-playbook.ts:15-25` 硬编码 4 研发席位；`team-playbooks.ts` 强制 `herdr_template`/`worktree_mode`；`pages/bots/` 存在 3 处重复管理界面。 | Wave 16 (`W16-4b`) |
| **P2-06** | 模块化拆分 7,837 行 `server/src/core.ts` | §1.4 (`core.ts`), Part 3 P2 | **待实施** | `server/src/core.ts` 仍为 7,837 行单体，`server/src/{goals,runs,subagents,approvals}/ [NEW]` 尚未创建。 | Wave 16 (`W16-4a`) |
| **P2-07** | 收敛统一 `/inbox`（`OmnichannelInbox` + `InboxView` + `NeedsYouStrip`） | §1.2, Part 3 P2 | **待实施** | `OmnichannelInbox.tsx`、`bots/InboxView.tsx` 与 `NeedsYouStrip.tsx` 仍各自承载分诊切片。 | Wave 16 (`W16-3`) |
| **P2-08** | 隔离 `commerce/`、`media/`、`scenarios/` 路由至特性开关 | §1.4, Part 3 P2 | **待实施** | `server/src/{commerce,media,scenarios}/` 仍默认内联注册至通用控制面与 `cli.ts`/`mcp.ts`。 | Wave 16 (`W16-4b`) |

#### Phase 3（P3）：生产级通用 Agent 治理能力补齐

| 编号 | 事项名称 | 路线图坐标 | `a2afc3a` 状态 | 核验事实与剩余差量 | 目标波次 |
|---|---|---|---|---|---|
| **P3-01** | 多用户 `Workspace` RBAC & `actor_identities` & `resource_acls` | §1.4 (`auth/`, `http/auth.ts:119`), Part 2 §2.1 #1 | **待实施** | `http/auth.ts:118-119` 仍仅校验单 `PA_OWNER_REF`（不匹配抛 404）；DB 无 `workspaces`/`workspace_members`/`actor_identities`/`resource_acls`。 | Wave 17 (`W17-1`) |
| **P3-02** | Standing-Grant 授权账本（`assistant_approval_grants`）& `top_level_only` 守卫 | Part 2 §2.1 #2, Dual-Product §4.2.3 | **待实施** | 无持久化授权账本表、无 `top_level_only` 冒泡隔离与 `deviceLocked` 降级逻辑，`/system` 与 `/inbox` 无常驻授权吊销台账。 | Wave 17 (`W17-1`) |
| **P3-03** | Pre-Flight 预算预扣账本（Reserve-Commit-Release） | Part 2 §2.6 #1, Part 3 P3 | **待实施** | `db/schema.ts:408` 有 `assistantBudgetReservations` 雏形，但 `usage/`（仅 1 文件）与 `routines/budgets.ts` 未实现并发扇出原子预扣/结算/释放。 | Wave 17 (`W17-2`) |
| **P3-04** | 多 Provider 配额采集 & 哈希链不可篡改审计导出 | §1.5 (`node/internal/quota/`), Part 2 §2.6 #2–3 | **待实施** | `quota.go:18-24` 仅读取 `.codex/sessions`；`assistantAuditEntries`（`db/schema.ts:300`）缺 `prev_hash`/`entry_hash`；`server/src/audit/ [NEW]` 尚未建立。 | Wave 17 (`W17-2`) |
| **P3-05** | 类型化 DAG 委派图 + `DelegationPacket` 上下文隔离 + `TriageIntake` + 5s/10s SLA | Part 2 §2.4 #1–4, Dual-Product §4.2.2 | **待实施** | `teams/constants.ts:4-5` 写死 `MAX_SUBAGENT_DEPTH = 1..2`；缺隔离 `DelegationPacket`、`server/src/triage/ [NEW]` 及 5s ACK / 10s Heartbeat 超时转 `unknown` 守护。 | Wave 17 (`W17-3`) |
| **P3-06** | 统一资产治理（`AssetAndMemoryService`、ACL、不可变版本、`lares.asset_registry.v1`）& `/memory approval` 写闸门 | §1.2–§1.4, Part 2 §2.7, R2 §1.3–1.5 | **待实施** | `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts` 仍各自为政；`MemorySkillStudio.tsx` 含 8 处裸 `fetch`；`client-core/src/asset*.ts` 尚未合并。 | Wave 17 (`W17-4a`, `W17-4b`) |

#### Phase 4（P4）：生产级移动端壳、垂直/研发域插件化隔离与终态加固

| 编号 | 事项名称 | 路线图坐标 | `a2afc3a` 状态 | 核验事实与剩余差量 | 目标波次 |
|---|---|---|---|---|---|
| **P4-01** | 生产级移动端伴侣壳（PWA + Capacitor `apps/mobile-native` + `@pa/mobile` 收敛） | §1.3, Part 2 §2.8, Part 3 P4 | **待实施** | `apps/mobile/`（5 源文件）、`apps/mobile-native/`（未接 `apps/web/dist`）、`components/mobile/`（4 文件）仍相互割裂。 | Wave 18 (`W18-1`) |
| **P4-02** | 研发专属域插件化外置（`dev-host` / Herdr 扩展边界） | §1.2–§1.5, Part 3 P4 | **待实施** | `runtime/worktree.ts`、`team-playbooks.ts` 研发剧本、`node/internal/gitx/gitx.go`、`GitDiffPane.tsx`、`AcpTeamShowcaseMock` 仍耦合在主干。 | Wave 18 (`W18-2a`, `W18-2b`) |
| **P4-03** | 垂直行业与重视觉模块外置（`commerce/`、`media/`、`scenarios/`、`OfficeScene`、`photos/`、`spatial/`） | §1.2, §1.4, Master Plan §2.3 #6 | **待实施** | `OfficeScene.tsx`（188 行仍动态引入 `three`）、`library/photos/`（5 文件）、`library/spatial/`（9 文件）、`components/market/`、`components/media/` 仍在主应用树中。 | Wave 18 (`W18-3a`, `W18-3b`) |
| **P4-04** | 清理 `App.tsx` 遗留重定向表 & 终态全仓验证加固 | §1.2 (`App.tsx:90,112-136`), Part 3 P4 | **待实施** | `App.tsx:90,112-136` 仍含 26 条旧重定向；需裁剪至最小兼容集并完成桌面打包、`workbench-ia.md` < 20ms 帧预算与全量 `bun run verify` 终态门禁。 | Wave 18 (`W18-4`) |

---

## 2. Wave 15+ 四大方向产品与技术架构设计（R1 全覆盖）

### 2.1 方向一：通用 Agent Team / Agent Bots 生产就绪能力补齐

围绕多用户生产运营的 8 个核心能力支柱，在 `P2–P4` 分层落地：

1. **多租户 Workspace RBAC 与 Standing-Grant 授权账本**：
   - 在 `server/src/auth/` 与 `db/schema.ts` 引入 `workspaces`、`workspace_members`（角色 `owner | admin | operator | viewer`）、`actor_identities`（`human | bot_actor`）与 `resource_acls`（覆盖 `bot_ref`、`team_ref`、`connector_ref`、`asset_ref`）。替换 `server/src/http/auth.ts:118-119` 的单 Owner 404 硬检查，同时向下兼容单人桌面版首启自动生成的默认个人 Workspace 与本机设备绑定。
   - 新增 `assistant_approval_grants`（`grant_ref`、`workspace_ref`、`subject_kind`、`subject_ref`、`capability_scope`、`pattern`、`security_mode`、`ask_mode`、`max_uses`、`used_count`、`expires_at`、`revoked_at`、`granted_by_user_ref`）。强制落实 **`top_level_only` 权限隔离守卫**：子 Agent（`depth >= 1`）或外部 Herdr 插件触发高危调用时只能向上冒泡至顶级审批收件箱，禁止写入永久 `"Always"` 规则；当 `deviceLocked === true` 时，所有活跃常驻授权强制降级为 `ask_mode: 'always'`，并在 `/system` 与 `/inbox` 提供可视化吊销台账。
2. **统一 `TriggerDispatcher`（Zero-LLM `no_agent` + DLQ）**：
   - 合并 `runtime/scheduler.ts`、`routines/`、`events/` 与 `proactive/trigger-scheduler.ts` 为单一持久化调度内核 `TriggerDispatcher`，支持 `cron`（IANA 时区与夏令时）、`once`、HMAC `webhook` 与 `domain_event` 四类触发源。
   - 引入 **Zero-LLM `"no_agent"` 确定性脚本模式**：日常磁盘/端口/配额/接口巡检仅执行确定性探针，零 Token 消耗，仅在断言异常或跨越阈值时派生 LLM Run。
   - 提供时间桶幂等键 `idempotency_key = "${trigger_ref}:${bucket_iso}"`、Quiet Hours 免打扰时段（紧急审批可旁路）、指数退避与持久化 **`dead_letter_entries`（DLQ）**，在 `/agents?view=automation` 支持因果链追溯与重放。
3. **双向 `ChannelGateway` + `ConnectorRegistry` + 可配置 DLP**：
   - 统一实现 `lares.connector.v2`（`packages/contracts/src/connectors-v2.ts:21-33` 规范 10 态：`ready`、`unconfigured`、`unauthorized`、`expired_token`、`rate_limited`、`degraded`、`unreachable`、`reconcile_required`、`disabled`、`unknown`）。
   - 落地 `channel_bindings`（`(channel_kind, external_account_id, external_thread_id) -> (workspace_ref, target_kind, target_ref)`）承载 Feishu / Telegram / Slack / Discord / WeCom / DingTalk 双向消息与抗重放一次性签名交互审批卡片。
   - 以分通道可配置 **`dlp_mode`（`count_only | redacted_summary | scoped_full`）** 取代 `channels/service.ts:5` 硬编码计数锁（`deviceLocked` 时强制退回 `count_only`），集成 OAuth 自动刷新、429 熔断器与固定解析 SSRF 出站代理（保留 `channels/egress.ts`）。
4. **类型化 DAG 委派、`DelegationPacket`、`TriageIntake` 与 5s/10s SLA**：
   - `TeamRunGraph` 支持基于 `capability_tags` 的通用节点路由、按团队策略可配置的深度/扇出上限（解除 `teams/constants.ts:4-5` `MAX_SUBAGENT_DEPTH = 2` 硬限制）、环路校验与跨运行时混编（`bot_llm` / `byoa_acp` / `herdr_terminal`）。
   - 子任务派发严格封包为隔离的 **`DelegationPacket`**（仅含 `goal`、`scoped_context_refs`、`expected_output_schema`、`budget_slice`），禁止透传父会话全量历史或无关凭据，叶子节点禁止再次派生。
   - 新增 `server/src/triage/ [NEW]` 实现 **`TriageIntake`**（`pending_triage | accepted | snoozed | declined | duplicate`），作为外部 IM/Webhook/触发器进入 `/inbox` 的防洪准入闸门。
   - 对外部节点与子 Bot 强制实施 **5s ACK / 10s Heartbeat SLA**，超时或失联统一置为 `unknown`（`reconcile_required`），严禁盲目重跑。
5. **非 Git 通用 `RunKernel` 与 `RunCheckpointStore`**：
   - 在 `server/src/run-kernel/receipt-gate.ts` 将 `ExecutionLease` 泛化为 5 种租约（`control_plane_memory`、`artifact_sandbox`、`connector_session`、`remote_pty`、`host_worktree`），配合 5 种 **`VerificationStrategy`**（`structured_output_schema`、`tool_receipt`、`api_assertion`、`human_attestation`、`worktree_command`），确保无 Git、无工作树的通用任务均签发加密签名 `ExecutionReceipt` 满足 `Goal` `CompletionEvidence` 约束。
   - 将 `RunCheckpointStore`（`run-kernel/checkpoint.ts`）正式接入 `ControlPlane` 执行循环，每轮持久化 `messages_snapshot`、`tool_ledger`、`scratchpad`、`token_usage`、`guard_state`，支撑崩溃恢复（`resumeFromLatest`）与分叉（`forkFromCheckpoint`）。
6. **Pre-Flight 预算预扣、多 Provider 配额与哈希链审计**：
   - 在 `server/src/usage/` 与 `routines/budgets.ts` 基于 `assistant_budget_reservations` 实现 **Reserve-Commit-Release** 原子预扣协议：Run/DAG 扇出前按预估上限锁定额度，Turn 结束后按实测差额精确结算释放，按 `workspace / user / team / bot` 聚合软硬上限。
   - 扩展 `node/internal/quota/quota.go:18-24` 与 `gateway/` 采集器，覆盖 Claude / Pi / Gemini / Codex 本地会话及 OpenAI / Anthropic / Google / BYOK 响应头速率配额。
   - 新增 `server/src/audit/ [NEW]`，为 `assistant_audit_entries`（`db/schema.ts:300`）增加单调序列与 **`prev_hash` / `entry_hash`** 防篡改链，并在 `/system?section=stats` 提供脱敏 `JSONL` / `CSV` 导出。
7. **统一资产与记忆治理（`AssetAndMemoryService` + `/memory approval`）**：
   - 合并 `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts` 为单一 `AssetAndMemoryService`，全面落地 `lares.asset_registry.v1`（8 类资产、4 态生命周期、`AssetVersionSnapshot` 不可变版本与回滚、Team/Bot `acl_grants` 与 Fail-Closed `POST /v1/assets/resolve`）。
   - 实现 Hermes 式 **`/memory approval on | off`** 写入闸门：来自非受信任渠道或子代理的长期记忆写入自动截获为 `pending_memory_proposal`，经 `/inbox` 与 `/assets?tab=knowledge&kind=memory` Diff 审阅后方可晋升 `active`。
8. **生产级移动端伴侣壳**：
   - 依托 `apps/web` PWA（修复后的 4+1 `mobile-tabs.ts`）与 `apps/mobile-native/`（Capacitor 直接打包 `apps/web/dist`），把 `@pa/mobile` 与 `apps/web/src/components/mobile/` 的审批/对账/发件箱核心抽象收敛至 `@pa/client-core` 与 `@pa/ui-kit`；打通 Web Push、APNs/FCM、生物识别 `HTTP 423` 解锁、E2EE 扫码配对与 `since_seq` 断网续传；`FleetMobile` 严格保持只读（「只看，不操作」）。

---

### 2.2 方向二：Lares × Herdr 双产品深层联动

遵循 [Lares 与 Herdr 双产品独立演进及显式桥接架构设计](./lares-herdr-dual-product-architecture.md)，保持控制面与终端执行层正交解耦：

1. **切断直连旁路，转正持久化 `FleetHerdrCoreClient`（Wave 15B `W15B-1`）**：
   - 改造 `server/src/runtime/fleet-herdr-client.ts`，将目前仅存于内存 `Map` 的 `labelsByTerminal`、`parentByTerminal`、`templateByTerminal` 持久化到 Lares DB（`assistant_herdr_bindings` 或 `assistant_runs` 扩展列）。
   - 将 `server/src/main.ts:60` 切换为 `FleetHerdrCoreClient`，正式移除 `SocketHerdrCoreClient`（`herdr-core.ts:438,893`、`core.ts:79,2390`）与 `HerdrWorkspaceSync`（`main.ts:175-187`、`herdr-workspace.ts`）对本地 `herdr.sock` 的直连轮询；`AcpHerdrMirror` 统一订阅 `FleetHub` 节点事件投影。
2. **修正 `lares-node` × `herdr 0.9.5` 协议失配（Wave 15A `W15A-2` & Wave 15B `W15B-1`）**：
   - **P0 修复 `node/internal/herdr/attach_unix.go:153`**：将不存在的 `exec.Command(resolvedBin, "attach", "--pane", paneID)` 修正为 `herdr agent attach <target>`（按需携带 `--takeover`），`<target>` 来自 `AgentSessionProjection.herdr_agent_target`，并用真实协议/参数契约回归测试取代 `node/internal/server/raw_stream_test.go:242` 的假 Python 脚本遮掩。
   - **P1 对齐 `node/internal/herdr/herdr.go:507-524` `Resize` 契约**：停止向 `herdr pane.resize` 发送必然触发 `CodeUnsupported` 的 `cols`/`rows`；当 Web 终端视图需要精确 `cols × rows`（`SIGWINCH`）时强制调度 `pty_mode="raw"` 走 `executor.Native`（`/dev/ptmx` `TIOCSWINSZ`），而 Herdr 工作区相对布局缩放独立声明为 `terminal.layout_resize { direction, amount }`。
3. **重构 `HerdrReconcilePort` 与四大显式桥接契约（Wave 16 `W16-1`）**：
   - 消除 `server/src/run-kernel/herdr-reconcile.ts:15-40` 对虚构 `hc` 终端标签的依赖：进入 `unknown` 的 Run 仅经 **`FleetHub -> lares-node` 只读 `session.snapshot` + Lares DB 持久化绑定 `(run_ref, command_ref)` + `node/internal/sessionlog` 增量日志** 核验 `effect_confirmed` / `no_effect_proven` / `insufficient`，严格贯彻未知不归零、不盲目重试。
   - 全桥接链路统一使用 4 组契约：**`ExecutionLeaseRequest`**（`lares.bridge.lease.v1`）、**`ExecutionAdapterDispatch`**（`lares.bridge.dispatch.v1`）、**`AgentSessionProjection`**（`lares.bridge.session.v1`）与 **`NodeTerminalBridge`**（`pty_mode` / `herdr agent attach` 契约）。
4. **SLA、`top_level_only` 冒泡与四场景独立降级**：
   - 全链路强制执行 **5s ACK / 10s Heartbeat SLA** 与 **`top_level_only` 审批冒泡守卫**（Herdr 窗格/子 Agent 永不可反写 Lares 常驻白名单或 RBAC 权限）。
   - 保持 4 场景独立双向降级矩阵：
     - **场景 1（无 Herdr 或 `herdr.sock` 崩溃）**：Lares 控制面 100% 正常运作，`lares-node` `Hybrid` 执行器无缝回落至 `Native` PTY；运行中 Herdr Run 转为 `observability_disconnected`/`unknown` 待恢复对账，绝不阻塞 Lares 或判为失败重试。
     - **场景 2（Lares 控制面离线/重启）**：Herdr 与本机 24 类 CLI Agent、Worktree 及 JSONL 会话日志继续独立运行，重连后增量同步补账，严禁因心跳超时 `SIGKILL` 运行中 Agent。
     - **场景 3（Web 不支持 Canvas2D 或 `@xterm/xterm` 失败）**：`TerminalView.tsx` 自动触发 DOM 栅格逃生口（`ScreenGroup`/`ScreenLine`），且 `@xterm/xterm` 严格禁止流出 `/fleet`。
     - **场景 4（远端 SSH 节点断连或版本不兼容）**：`NodeLink` 上报 `disconnected`/`incompatible`，受影响节点 Run 转 `unknown -> reconcile_required`，不绕过 `StrictHostKeyChecking=yes` 且不波及其他节点或本地任务。

---

### 2.3 方向三：后端真实控制面契约补齐与控制面收敛

1. **跨包契约、Client 与 Mock 补齐（Wave 15B `W15B-2` & `W15B-3`）**：
   - **`@pa/contracts`**：保留 PR #77 合入的 `connectors-v2.ts`（`lares.connector.v2` 10 态规范枚举）；新增 **`packages/contracts/src/asset-registry.ts [NEW]`**（`lares.asset_registry.v1`：8 类 `UnifiedAssetKind`、4 态生命周期、`AssetAclGrant`、`AssetVersionSnapshot`、`/memory approval` 提议结构）；扩展 `packages/contracts/src/asset-uri.ts:92` `ASSET_REF_RE` 支持 `skl|mem|app|tpl|preset|cpk` 与可选 `@<version_id>`，并在 `index.ts` 导出；针对 `index.ts:101,170` 的 `character_anchor_unfrozen` 等垂直错误码按 `yeisme-evolutionary-change-policy` 安排渐进废弃期。
   - **`@pa/api-client`**：新增 **`packages/api-client/src/connectors-api.ts [NEW]`**（`ConnectorsTransport`）与 **`packages/api-client/src/runtime-config-api.ts [NEW]`**（统一承载 `/v1/runtimes/pi/config`、`/v1/runtimes/acp/auth-status`、`/v1/kernel/jev-policy`），并引入判别联合 **`TransportResult<T>`** 替代 `WorkbenchContext.tsx:1515-1536` 的静默 `return null`；后续在 P2/P3 补齐 Automation 与 Memory 强类型 Transport，彻底消灭前端页面裸 `fetch`。
   - **`@pa/api-mocks`**：新增 **`packages/api-mocks/src/runtime-config-mock.ts [NEW]`**（`MockRuntimeConfigTransport`）剥离 `EngineModelConfigPopover.tsx:94-161` 的内联 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY`；将 `packages/api-mocks/src/index.ts:56` 默认场景由 `'acp_team_showcase'` 切换为 **`'agent_team_ops'`**；全仓统一通过 `isMockRequested()` / `isMockModeEnabled()` 判定 `?mode=mock`（收口 `WorkbenchContext.tsx:267-268`、`plan-store.ts:232`、`SystemPage.tsx:169`、`proactive/store.ts:67`）。
   - **修复 `/v1/connectors` 混拼事故（Wave 16 `W16-3`）**：清理 `server/src/channels/connector-routes.ts:61` 的 `[...control.listConnectors(owner), ...items]` 混合数组与 `http/server.ts:1374-1388` 冲突分发，确保 `GET /v1/connectors` 纯净返回 `{ schema: 'lares.connector.v2', items, total }`。
2. **服务端控制面四栈收敛与 `core.ts` 拆分（Wave 16 `W16-1`..`W16-4`）**：
   - **拆分 `server/src/core.ts`（7,837 行）**：按领域抽离至 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`（与 P3 `server/src/triage/ [NEW]`、`server/src/audit/ [NEW]`），使 `core.ts` 退化为稳定兼容门面。
   - **3 套团队模型 -> `AgentTeam` + `GroupThread`**：合并 `server/src/teams/` 与 `server/src/social/` 核心协同（保留 `/standup`/`/handoff`/`/debate`/`OrgSpace`），移除 `server/src/team-playbooks.ts` 强制 `herdr_template`/`worktree_mode` 与 `teams/from-playbook.ts:15-25` 的 4 席位研发硬编码，提供通用研究/运营/客服/审批编队模板；`scenarios/` 先加特性开关，P4 外置。
   - **4 套调度循环 -> `TriggerDispatcher`**：合并 `runtime/scheduler.ts`、`routines/`、`events/` 与 `proactive/trigger-scheduler.ts`。
   - **3 套连接器/渠道栈 -> `ChannelGateway` + `ConnectorRegistry`**：合并 `connectors.ts`、`connectors-office/`（去除 `:85-89` 硬编码 `'not_configured'`）与 `channels/`。
   - **3 套检查点 -> `RunCheckpointStore`**：`RunCheckpointStore` 成为唯一非 Git 主干断点存储，`proactive/workflow-engine.ts` `openCheckpoint` 转为 `ApprovalGate`，Git `refs/pa/checkpoints/` 降级为 `host_worktree` 可选钩子。

---

### 2.4 方向四：前端剩余打磨与全仓冗余清理

1. **Wave 15A 剩余 P0 清理与内部断链归零**：
   - 物理清理 `packages/bff-client/`（0 Git 文件）与 `apps/web/src/components/apparatus/`（5 文件 + `apparatus-stage.test.tsx`），清除 `HostManagementView.tsx:179` 死注释；
   - 按 [ADR 0009](../adr/0009-ia-5-plus-1-convergence.md) 一次性修复 `mobile-tabs.ts:4,20`、`ShellSidebar.tsx:159,184`、`Hotbar.tsx:77`、`GuidePage.tsx:50,54,68,78,92`、`PageHost.tsx:71`、`BotProfilePage.tsx:90`、`desktop/capsule.go:107` 及 `manifest.webmanifest:25`、`sw.js:87,124`、`auth/auth-client.ts:41`（`pairingLink` `#/dispatch` -> `#/inbox`）、`NeedsYouStrip.tsx`、`RunReplayView.tsx`、`ThreadMoreMenu.tsx:28`、`notify*.ts`（含 `notify-center.ts:90,117,132,165,180`）、`BotDialogs.tsx`、`BotManagement.tsx:232`、`BotsPage.tsx`、`MarketSummonDrawer.tsx`、`DecideCards.tsx:107,185`、`AssetHubPanel.tsx:339,345`（`/media` & `#/media` -> `/assets?lens=gallery`，同步更新 `work-and-assets-polish.test.tsx:414`）、`asset-actions.ts:149`、`OutcomeReportPanel.tsx:112`、`app-shell/hotbar-actions.ts`、`lib/{bots-route.ts,side-pane.ts,thread-attention.ts,event-cues.ts}` 中的全部 `/workbench`、`/dispatch`、`/market`、`/media`、`/runs/:ref`、`/quests?tab=decide` 过期跳转。
2. **Wave 15B P1 前端核心模块收尾**：
   - **`5+1` IA 落地**：更新 `apps/web/src/app-shell/scenes.ts:47-58`（`automation` 并入 `agents` `also: ['/automation']`，主侧栏严格 5 项 + `system` 1 项，从 `bots.also` 移出 `/fleet` 与 `/machines`），同步更新 `scenes-navigation.test.ts`、`w8-automation-kernel-ui.test.tsx` 与 `lares-ia.spec.ts`。
   - **连接器与运行时配置迁移**：`ConnectorsPage.tsx` 改用 `ConnectorsTransport`；`EngineModelConfigPopover.tsx` 剥离 `MOCK_*` 与 6 处裸 `fetch` 至 `runtime-config-api.ts [NEW]` + `MockRuntimeConfigTransport`，并与 `RuntimeModelPicker` 分层合并为 `ComposerEngineCapsule` + `EngineAdvancedSettingsDialog`，同步更新 `w11`/`w12` 测试。
   - **三层输入器终态收口**：将 `CenteredAgentBar.tsx:1106` 原生 `<textarea>` 迁移为 `<PromptComposer layoutVariant="floating" />`，把 `:514-521` 的 `needs_confirmation` 与 `unknown` 接通共享 `<ConfirmDialog>` 与 `runReconcile` 并接入上传/排队；将 `ThreadChatView.tsx:535` 从 `packages/ui-kit/src/bots.tsx:431` 旧 `Composer` 迁移至 `ThreadComposer`/`PromptComposer`，随后废弃/移除旧 `Composer`。
   - **`LibraryPage` 遗留项收口**：将 `AssetsBrowser.tsx:204` 内存 `localFavorites` 替换为持久化 `starred`；删除 `:1279` 重复 `assets-tag-input`（统一保留 `AssetInspector`）；退役 `AssetSideView.tsx:7` 与 `GenomeWorkshop` 调用的 1000 条全量 `useAssetData`；修复 `useSpatialAssets.ts:84` 空 `content_path` 注入；更新 `assets*.spec.ts`/`media.spec.ts` 携带 `?lens=gallery`，并一并修复基线 `bots-teams-group.test.tsx`（`#/teams`）回归。
   - **`todo/` 与 `tasks/` 双树合并（三阶段有界 PR）**：第一阶段（`W15B-5a`）在 `@pa/client-core`（`todo-board.ts`/`todo-stats.ts`/`todo-views.ts` 3 文件）抽象共享任务视图模型，将 `components/todo/`（23 文件）内部模块迁入 `apps/web/src/components/tasks/` 并更新 `components/tasks/` 内 15 个文件的 `../todo/` 相对导入（~41 路径 `<= 50`）；第二阶段（`W15B-5b`）将 `AppShell.tsx`、`Hotbar.tsx`、`QuickBoard.tsx`、`ShellSidebar.tsx`、`side-pane-registry.tsx`、`AgentsPage.tsx`、`DispatchDesk.tsx`、`QuickAssign.tsx`、`TasksStatsTab.tsx`、`BotTasksTab.tsx`、`OutcomeReportPanel.tsx`（11 外部源码）及 10 个单测（共 21 路径）全部切换至 `apps/web/src/components/tasks/`；第三阶段（`W15B-6`）单独删除 23 个 `apps/web/src/components/todo/` 文件，确保每次暂存严格 `<= 50` 路径。
3. **Wave 16–18 前端收口与插件化隔离**：
   - **Wave 16（P2）**：拆出专用删除波次清除未挂载的 24 文件 `apps/web/src/features/proactive/components/`（同步迁移领域卡片至 `/agents?view=automation` `AutomationPage` 并消解 `apps/web/src/pages/automation/automation-types.ts:665-922` 的 12 处裸 `fetch`）；将 `OmnichannelInbox`、`bots/InboxView`、`NeedsYouStrip` 收敛为单一 `/inbox`；将 `system/` 重复的 `ConnectorsPanel`/`ChannelsPanel`/`TelegramBridgePanel` 收归 `/connectors`；将 `BotsManagePage` + `TeamsManagePage` 合并并移除重复 `BotManagement`。
   - **Wave 17（P3）**：在 `/assets?tab=knowledge&kind=memory` 与 `/inbox` 落地 `/memory approval` 提案 Diff 审阅并收敛 `MemoryVaultPanel` + `MemorySkillStudio`（去除 8 处裸 `fetch`）+ `SkillAssets`；在 `/system` 与 `/inbox` 增加 Standing-Grant 吊销台账。
   - **Wave 18（P4）**：收敛 `apps/mobile/`、`apps/mobile-native/` 与 `components/mobile/`；将 `GitDiffPane.tsx`、`runtime/worktree.ts`、`node/internal/gitx/`、`team-playbooks` 研发剧本与 `AcpTeamShowcaseMock` 外置至 `dev-host` / Herdr 可选扩展边界；将 `OfficeScene.tsx`（`three`）、`library/photos/`、`library/spatial/`、`components/market/`、`components/media/` 与 `server/src/{commerce,media,scenarios}/` 隔离为可选扩展；按 [ADR 0009](../adr/0009-ia-5-plus-1-convergence.md) 裁剪 `App.tsx:90,112-136` 旧重定向表至最小兼容集并完成全量门禁加固。

---

## 3. Wave 15+ 分波次实施排期、依赖 DAG、写域拆分与验收门禁（R2）

### 3.1 OpenSpec 变更编排与总依赖 DAG

为遵循「先收尾 Wave 14 遗留 P0/P1，再按 P2 → P3 → P4 推进」及每次提交严格受 `scripts/check-staged.mjs` **`<= 50` 暂存路径** 限制的要求，Wave 15+ 划分为 **5 个主波次（Wave 15A → Wave 15B → Wave 16 → Wave 17 → Wave 18）**，对应 **4 个 OpenSpec Change**：

- `openspec/changes/lares-wave15-closeout-and-herdr-bridge-v1` → **Wave 15A（P0 收尾） + Wave 15B（P1 收尾与 Herdr 解耦）**
- `openspec/changes/lares-control-plane-convergence-v1` → **Wave 16（P2 控制面收敛与非 Git 内核）**
- `openspec/changes/lares-production-governance-v1` → **Wave 17（P3 生产级治理支柱）**
- `openspec/changes/lares-mobile-and-extensions-v1` → **Wave 18（P4 移动端壳与扩展外置加固）**

```mermaid
flowchart TB
    subgraph W15A["Wave 15A：P0 收尾与节点 CLI 修复"]
        W15A1["W15A-1<br/>Web P0 清理 & 过期路由修复<br/>(apparatus/bff-client/mobile-tabs/Hotbar/Guide)"]
        W15A2["W15A-2<br/>Go CLI & 胶囊修复<br/>(attach_unix.go / capsule.go / raw_stream_test)"]
    end

    subgraph W15B["Wave 15B：P1 三泳道收敛"]
        direction TB
        L1["Lane 1 · W15B-1<br/>Herdr 解耦<br/>(FleetHerdrCoreClient DB / herdr.go Resize / gitx cap)"]
        L2a["Lane 2a · W15B-2<br/>跨包契约与 Mock 基座<br/>(asset-registry / api-client / api-mocks)"]
        L2b["Lane 2b · W15B-3<br/>连接器与 EngineModelConfigPopover 迁移"]
        L3a["Lane 3a · W15B-4<br/>5+1 scenes.ts / CenteredAgentBar / ThreadChatView / Library"]
        L3b1["Lane 3b1 · W15B-5a<br/>client-core + todo/ 23 文件迁入 tasks/ + 15 个 ../todo 导入"]
        L3b2["Lane 3b2 · W15B-5b<br/>11 外部源码 + 10 单测迁至 components/tasks/"]
        L3c["Lane 3c · W15B-6<br/>物理删除 components/todo (23 文件)"]
    end

    subgraph W16["Wave 16：P2 服务端控制面收敛"]
        W161["W16-1<br/>非 Git ExecutionLease + VerificationStrategy<br/>+ RunCheckpointStore + HerdrReconcilePort"]
        W162a["W16-2a<br/>TriggerDispatcher + AutomationPage API"]
        W162b["W16-2b<br/>删除 proactive/components (24 文件) + 测试"]
        W163["W16-3<br/>ChannelGateway + ConnectorRegistry<br/>+ /connectors & /inbox 收敛"]
        W164a["W16-4a<br/>core.ts 拆分 (goals/runs/subagents/approvals)"]
        W164b["W16-4b<br/>teams+social 合并 / 去研发化 / 垂直开关"]
    end

    subgraph W17["Wave 17：P3 生产级治理补齐"]
        W171["W17-1<br/>Workspace RBAC + Standing-Grant (top_level_only)"]
        W172["W17-2<br/>Pre-Flight 预算预扣 + 多 Provider 配额 + 哈希审计"]
        W173["W17-3<br/>DAG 委派图 + DelegationPacket + TriageIntake + 5s/10s SLA"]
        W174a["W17-4a<br/>AssetAndMemoryService + /memory approval 后端与契约"]
        W174b["W17-4b<br/>/assets + /inbox + MemorySkillStudio/SkillAssets 前端收敛"]
    end

    subgraph W18["Wave 18：P4 移动壳、扩展外置与终态加固"]
        W181["W18-1<br/>PWA + Capacitor apps/mobile-native 收敛"]
        W182a["W18-2a<br/>dev-host 服务端/节点/Mock 外置 (worktree/gitx/AcpShowcase)"]
        W182b["W18-2b<br/>Web GitDiffPane 外置与机群宿主门控"]
        W183a["W18-3a<br/>Server 垂直域外置 (commerce/media/scenarios/cli/mcp/server.ts)"]
        W183b["W18-3b<br/>Web 重视觉与垂直插件外置 (OfficeScene/photos/spatial/market/media)"]
        W184["W18-4<br/>App.tsx 裁剪 & 全仓构建/E2E/Axe 终态门禁"]
    end

    W15A2 --> L1
    W15A1 --> L2a --> L2b --> L3a
    W15A1 --> L3b1 --> L3b2 --> L3c

    L1 --> W161
    L1 -.-> W162a
    L2a --> W161
    L3a --> W162a --> W162b
    L3b2 -.-> W162a
    L3b2 -.-> W162b
    L3c -.-> W162b
    L2b --> W163
    L3a --> W163
    W161 --> W164a --> W164b
    L3a -.-> W164b
    L3b2 -.-> W164b

    W161 --> W171
    W162b --> W171
    W163 --> W171
    W164b --> W171
    W171 --> W172 --> W173
    L2a -.-> W174a
    W171 --> W174a --> W174b

    W172 --> W181
    W173 --> W181
    W174b --> W181
    W161 --> W182a
    W164b --> W182a
    W173 -.->|Wave 17 治理门禁| W182a
    W174b -.->|Wave 17 治理门禁| W182a
    W182a --> W182b --> W184
    W164b --> W183a
    W173 -.->|Wave 17 治理门禁| W183a
    W174a -.-> W183a
    W174b -.->|Wave 17 治理门禁| W183a
    W182a -.-> W183a
    W164b --> W183b
    W174b --> W183b
    W182b -.-> W183b
    W183a --> W183b
    W181 --> W184
    W183a --> W184
    W183b --> W184
```

---

### 3.2 各波次子 PR 详细排期、`LARES_WRITE_SCOPE` 写域拆分与验收门禁

> **写域约束铁律**：每个子 PR 均须在提交前设置 `LARES_WRITE_SCOPE` 且严格控制暂存路径 **`<= 50`**；大目录删除/迁移（如 `components/todo/` 23 文件、`proactive/components/` 24 文件、`core.ts` 拆分）已显式拆分为独立子 PR 以保证单次提交路径数处于安全水位（`<= 35`）。所有集成门禁必须通过 `node scripts/run-verification.mjs` 在 `temp/integration-test-runs/<run-id>/summary.json` 输出 `"status": "passed"`。

#### 1. Wave 15A — P0 收尾与节点 CLI 修复（目标归属：`lares-wave15-closeout-and-herdr-bridge-v1`）

| 子 PR | 覆盖条目与核心交付 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 | 客观验收门禁命令 |
|---|---|---|---|---|---|
| **W15A-1** | 物理删除 `packages/bff-client/`（0 Git 路径）与 `apps/web/src/components/apparatus/`（5 文件 + `apparatus-stage.test.tsx`）；清理 `HostManagementView.tsx:179` 死注释；修复 `mobile-tabs.ts:4,20`、`ShellSidebar.tsx:159,184`、`Hotbar.tsx:77`、`GuidePage.tsx:50,54,68,78,92`、`PageHost.tsx:71`、`BotProfilePage.tsx:90`、`manifest.webmanifest:25`、`sw.js:87,124`、`auth/auth-client.ts:41`（`pairingLink` `#/dispatch` -> `#/inbox`）、`NeedsYouStrip.tsx`、`RunReplayView.tsx`、`ThreadMoreMenu.tsx:28`（`/dispatch?show=live`）、`notify*.ts`（含 `notify-center.ts:90,117,132,165,180` `/dispatch?show=inbox` 与 `/quests?tab=decide`）、`BotDialogs.tsx`、`BotManagement.tsx:232`（`/market`）、`BotsPage.tsx`、`MarketSummonDrawer.tsx`、`DecideCards.tsx:107,185`（`/quests?tab=decide`）、`AssetHubPanel.tsx:339,345`（`/media` 与 `#/media` -> `/assets?lens=gallery`，同步更新 `work-and-assets-polish.test.tsx:414`）、`asset-actions.ts:149`（`/runs/:ref`）、`OutcomeReportPanel.tsx:112`（`#/runs/`，将在 `W16-2b` 删除）、`bots-route.ts`、`side-pane.ts`、`hotbar-actions.ts`、`thread-attention.ts`、`event-cues.ts` 过期路由与同步单测/E2E。 | `apps/web/src/components/apparatus,apps/web/src/pages/fleet/HostManagementView.tsx,apps/web/src/app-shell,apps/web/src/auth/auth-client.ts,apps/web/src/pages/guide,apps/web/src/pages/plugin-pages/PageHost.tsx,apps/web/src/pages/bots,apps/web/src/pages/audit/DecideCards.tsx,apps/web/src/pages/library/AssetHubPanel.tsx,apps/web/src/pages/library/asset-actions.ts,apps/web/src/features/proactive/components/OutcomeReportPanel.tsx,apps/web/src/components/office/NeedsYouStrip.tsx,apps/web/src/components/RunReplayView.tsx,apps/web/src/components/market/MarketSummonDrawer.tsx,apps/web/src/lib,apps/web/public,apps/web/tests` | ~31 | M1 (`ADR 0009`) | ``rg -n "GlobalBotDock\|components/apparatus\|['\"`#](/workbench\|/dispatch\|/market\|/media\|/quests\?tab=decide)" apps/web/src apps/web/public -g '!App.tsx'`` 为空；`node scripts/check-ui-selectors.mjs` 通过；`bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W15A-2** | 修复 `desktop/capsule.go:107` 默认路由（`"/dispatch"` -> `"/inbox"`）与 `desktop/capsule_test.go:254`；修复 `node/internal/herdr/attach_unix.go:153`（`herdr agent attach <target> [--takeover]`），并将 `node/internal/server/raw_stream_test.go:242` 假 Python 脚本替换为真实参数/协议契约测试；固化 `-race` 禁用校验。 | `desktop/capsule.go,desktop/capsule_test.go,node/internal/herdr/attach_unix.go,node/internal/server/raw_stream_test.go` | ~6 | 无 | 分别在 `node/` 与 `desktop/` 执行 `CGO_ENABLED=0 go test -count=1 ./...` 与 `go vet ./...`（**严禁 `-race`**）；`bun run verify` -> `summary.json` `"status": "passed"`。 |

#### 2. Wave 15B — P1 收尾（三泳道并/串行推进，归属 `lares-wave15-closeout-and-herdr-bridge-v1`）

| 子 PR | 泳道与核心交付 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 | 客观验收门禁命令 |
|---|---|---|---|---|---|
| **W15B-1** | **Lane 1（Herdr 执行解耦）**：为 `FleetHerdrCoreClient` 落地 DB 持久化绑定表/列，切换 `server/src/main.ts:60` 至 `FleetHerdrCoreClient`；下线 `SocketHerdrCoreClient`（`herdr-core.ts:438,893`、`core.ts:79,2390`）与 `HerdrWorkspaceSync`（`main.ts:175-187`，`herdr-workspace.ts` 仅移除 `startHerdrWorkspaceSync`，保留 `diagnoseLocalHub`/`probeLocalHerdr`/`HERDR_ALLOWED_KEYS` 供 `onboarding/routes.ts:6` 与 `office-bridge.ts:2` 兼容消费），将 `AcpHerdrMirror` 迁至 `FleetHub` 投影；对齐 `node/internal/herdr/herdr.go:507-524` `Resize` 与 `pty_mode=raw` 契约；在 `node/internal/server/server.go:101` 将 `gitx` 标为可选 `dev_host_git` 能力。 | `server/src/main.ts,server/src/core.ts,server/src/db,server/src/runtime,server/tests,node/internal/herdr/herdr.go,node/internal/server` | ~18 | W15A-2 | `rg -n "SocketHerdrCoreClient\|HerdrWorkspaceSync" server/src` 返回空；`CGO_ENABLED=0 go test -count=1 ./...`；`bun run db:check && bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W15B-2** | **Lane 2a（契约、API Client 与 Mock 基座）**：新增 `packages/contracts/src/asset-registry.ts [NEW]`（`lares.asset_registry.v1`）并扩展 `asset-uri.ts:92` `ASSET_REF_RE`（含 `skl\|mem\|app\|tpl\|preset\|cpk` 与 `@<version_id>`）及 `index.ts` 导出；在 `@pa/api-client` 新增 `TransportResult<T>`、`connectors-api.ts [NEW]`（`ConnectorsTransport`）与 `runtime-config-api.ts [NEW]`；在 `@pa/api-mocks` 新增 `runtime-config-mock.ts [NEW]`（`MockRuntimeConfigTransport`），将 `index.ts:56` 默认场景切换为 `'agent_team_ops'` 并统一 `isMockRequested()`；验证 `packages/dsh-plugin` 及契约/Client/Mock 单测。 | `packages/contracts/src,packages/contracts/tests,packages/api-client/src,packages/api-client/tests,packages/api-mocks/src,packages/api-mocks/tests,packages/dsh-plugin` | ~20 | W15A-1 | `bun run typecheck && bun run --cwd packages/dsh-plugin test && bun run test` 通过；`rg -n "acp_team_showcase" packages/api-mocks/src/index.ts` 为空。 |
| **W15B-3** | **Lane 2b（连接器与运行时配置前端迁移）**：迁移 `ConnectorsPage.tsx` 消除 9 处裸 `fetch()` 改调 `ConnectorsTransport`；修正 `WorkbenchContext.tsx:267-268,1515-1536`（`isMockRequested()`、`'agent_team_ops'`、`TransportResult<T>`）及 `apps/web/src/components/plans/plan-store.ts:232`、`SystemPage.tsx:169`、`proactive/store.ts:67`；剥离 `EngineModelConfigPopover.tsx:94-161` 内联 `MOCK_*` 与 6 处裸 `fetch()` 接入 `runtime-config-api.ts [NEW]` + `MockRuntimeConfigTransport`，与 `RuntimeModelPicker` 合并为 `ComposerEngineCapsule` + `EngineAdvancedSettingsDialog`；更新 `w11`、`w12`、`transport-mode.ts`。 | `apps/web/src/pages/connectors/ConnectorsPage.tsx,apps/web/src/context/WorkbenchContext.tsx,apps/web/src/lib/transport-mode.ts,apps/web/src/components/composer-toolbar,apps/web/src/components/plans/plan-store.ts,apps/web/src/pages/system/SystemPage.tsx,apps/web/src/features/proactive/store.ts,apps/web/tests` | ~19 | W15B-2 | `rg -n "MOCK_PI_CONFIG\|MOCK_ACP_ITEMS\|MOCK_JEV_POLICY" apps/web/src` 返回空；`bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W15B-4** | **Lane 3a（`5+1` IA、三层输入器与 Library 收尾）**：更新 `apps/web/src/app-shell/scenes.ts:47-58`（`automation` 并入 `agents`，严格 `5+1`，从 `bots.also` 移除 `/fleet`、`/machines`）、按 `ADR 0009:79-83` 切换 `apps/web/src/App.tsx` Wave 15B 重定向目标（`index`/`*`/`workbench`/`dispatch`/`today`/`approvals` -> `/inbox`、`runs/:ref` -> `/agents?run=:ref`）与 `lares-ia.spec.ts` / `steward.spec.ts` / `w8-automation-kernel-ui.test.tsx`；迁移 `CenteredAgentBar.tsx:1106` 至 `<PromptComposer layoutVariant="floating" />` + `<ConfirmDialog>` + `runReconcile`；迁移 `ThreadChatView.tsx:535` 脱离 `ui-kit/src/bots.tsx:431` 旧 `Composer`，并在 `packages/ui-kit/src/bots.tsx` 保留 `@deprecated Composer` 兼容导出（或同步迁移 `apps/web/tests/unit/mobile-390-audit.test.tsx:13,211` 至 `PromptComposer`）；完成 `LibraryPage` 收尾（`localFavorites` -> `starred`、移除 `:1279` 重复 `assets-tag-input`、退役 `useAssetData` 1000 条加载、修复 `useSpatialAssets.ts:84`、同步 `assets*.spec.ts`/`media.spec.ts` `?lens=gallery` 及修复 `bots-teams-group.test.tsx`）。 | `apps/web/src/App.tsx,apps/web/src/app-shell/scenes.ts,apps/web/src/components/bots/CenteredAgentBar.tsx,apps/web/src/components/composer,apps/web/src/components/ThreadComposer.tsx,apps/web/src/pages/fleet/ThreadChatView.tsx,apps/web/src/pages/library,apps/web/src/pages/bots/genome,packages/ui-kit/src/bots.tsx,apps/web/tests` | ~27 | M1 (`ADR 0009`), W15B-3 | `node scripts/check-ui-selectors.mjs` 通过；`bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W15B-5a** | **Lane 3b1（`todo/` + `tasks/` 合并阶段一：模型统一、内部模块迁移与 15 处 `../todo/` 导入重写）**：在 `packages/client-core/src/todo-board.ts`、`todo-stats.ts`、`todo-views.ts`（3 文件）抽象统一任务视图模型；将 `apps/web/src/components/todo/`（23 模块，0 文件名重叠）内部实现并入 `apps/web/src/components/tasks/`，并同步将 `components/tasks/` 内 15 个文件（`AgendaView.tsx`、`CalendarView.tsx`、`DescribeView.tsx`、`ListView.tsx`、`ProjectSettings.tsx`、`TableView.tsx`、`TaskBatchBar.tsx`、`TaskDagPlanView.tsx`、`TaskFormView.tsx`、`TaskSidebar.tsx`、`TaskViewHost.tsx`、`TimelineView.tsx`、`table-cells.tsx`、`task-drag.tsx`、`task-model.ts`）的 `../todo/...` 相对导入切为 `components/tasks/` 本地导入（同时服务 `QuickBoard`/`TaskEditorHost` 与 `BotTasksTab`）。 | `packages/client-core/src/todo-board.ts,packages/client-core/src/todo-stats.ts,packages/client-core/src/todo-views.ts,apps/web/src/components/tasks` | ~41 | W15A-1 | `rg -l "\.\./todo/" apps/web/src/components/tasks` 返回空；`bun run typecheck && bun run test:client` 通过。 |
| **W15B-5b** | **Lane 3b2（`todo/` + `tasks/` 合并阶段二：11 外部源码与 10 单测消费者迁移）**：将全部 11 个外部源文件（`AppShell.tsx`、`Hotbar.tsx`、`QuickBoard.tsx`、`ShellSidebar.tsx`、`side-pane-registry.tsx`、`AgentsPage.tsx`、`DispatchDesk.tsx`、`QuickAssign.tsx`、`TasksStatsTab.tsx`、`BotTasksTab.tsx`、`OutcomeReportPanel.tsx`）与 10 个单测文件（`agents-lane-linkage.test.tsx`、`agents-lane-workcard.test.tsx`、`references.test.tsx`、`task-dag-and-draft.test.tsx`、`task-editing.test.ts`、`todo-card.test.tsx`、`todo-groups-tags.test.ts`、`todo-kanban.test.ts`、`todo-quick-add.test.ts`、`ui-polish-claude.test.tsx`）切至 `apps/web/src/components/tasks/`。 | `apps/web/src/app-shell/AppShell.tsx,apps/web/src/app-shell/Hotbar.tsx,apps/web/src/app-shell/QuickBoard.tsx,apps/web/src/app-shell/ShellSidebar.tsx,apps/web/src/app-shell/side-pane-registry.tsx,apps/web/src/pages/agents/AgentsPage.tsx,apps/web/src/pages/agents/DispatchDesk.tsx,apps/web/src/pages/agents/QuickAssign.tsx,apps/web/src/pages/audit/TasksStatsTab.tsx,apps/web/src/pages/bots/BotTasksTab.tsx,apps/web/src/features/proactive/components/OutcomeReportPanel.tsx,apps/web/tests/unit/agents-lane-linkage.test.tsx,apps/web/tests/unit/agents-lane-workcard.test.tsx,apps/web/tests/unit/references.test.tsx,apps/web/tests/unit/task-dag-and-draft.test.tsx,apps/web/tests/unit/task-editing.test.ts,apps/web/tests/unit/todo-card.test.tsx,apps/web/tests/unit/todo-groups-tags.test.ts,apps/web/tests/unit/todo-kanban.test.ts,apps/web/tests/unit/todo-quick-add.test.ts,apps/web/tests/unit/ui-polish-claude.test.tsx` | 21 | W15B-5a | `rg -l "(\.\./todo/|components/todo)" apps/web/src apps/web/tests -g '!apps/web/src/components/todo/**'` 返回空；`bun run test:client && node scripts/check-ui-selectors.mjs` 通过。 |
| **W15B-6** | **Lane 3c（`todo/` + `tasks/` 合并阶段三：物理删除 `components/todo/`）**：物理删除 23 个跟踪文件 `apps/web/src/components/todo/` 并验证全仓构建与零断链。 | `apps/web/src/components/todo` | 23 | W15B-5b | `bun run verify` -> `summary.json` `"status": "passed"`。 |

#### 3. Wave 16 — P2 控制面收敛与非 Git 运行内核（归属 `lares-control-plane-convergence-v1`）

| 子 PR | 交付范围与目标文件 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 | 客观验收门禁命令 |
|---|---|---|---|---|---|
| **W16-1** | **非 Git `RunKernel`、`RunCheckpointStore` 与 `HerdrReconcilePort` 重构**：在 `server/src/run-kernel/receipt-gate.ts` 落地 5 类 `ExecutionLease` 与 5 类 `VerificationStrategy`，签发非 Git `ExecutionReceipt`；重构 `herdr-reconcile.ts` 改查 `FleetHub` + DB 绑定 + `sessionlog`（零 `hc` 标签）并同步更新 `main.ts:79`（`new HerdrReconcilePort(herdrClient)`）；将 `RunCheckpointStore`（`checkpoint.ts`）接入 `core.ts:1023` `ControlPlane` 执行循环与 `http/server.ts:150,325` 路由并把 `proactive/workflow-engine.ts` `openCheckpoint` 转为 `ApprovalGate`，`runtime/worktree.ts` Git 检查点降级为可选钩子。 | `server/src/run-kernel,server/src/core.ts,server/src/main.ts,server/src/http/server.ts,server/src/runtime/worktree.ts,server/src/proactive/workflow-engine.ts,server/src/db,server/tests,packages/contracts/src` | ~25 | W15B-1, W15B-2（Wave 16 内与 `W16-2a`、`W16-3` 串行合入共享文件，推荐合入序：`W16-1 -> W16-2a -> W16-3`） | `bun run db:check && bun run db:migrate && bun run test:server` 验证非 Git `ExecutionReceipt` 与 `resumeFromLatest`/`forkFromCheckpoint`。 |
| **W16-2a** | **统一 `TriggerDispatcher` 与 `AutomationPage` 收口**：合并 `runtime/scheduler.ts`、`routines/`、`events/`、`proactive/trigger-scheduler.ts` 为单一 `TriggerDispatcher`（Cron IANA/DST、`once`、HMAC `webhook`、`domain_event`、Zero-LLM `no_agent`、时间桶幂等、Quiet Hours、DLQ）；保留 `routinesFor`/`startScheduler`/`budgetsFor` 向后兼容门面导出，保障次级调用方类型安全；在 `main.ts`/`http/server.ts` 接入 `TriggerDispatcher`；在 `@pa/api-client` 新增 Automation Transport；将 `AutomationPage`（`/agents?view=automation`，合并 `OutcomeReport`/`Checkpoint`/`IntentContract` 卡片）迁出 `apps/web/src/pages/automation/automation-types.ts:665-922` 的 12 处裸 `fetch()`。 | `server/src/runtime/scheduler.ts,server/src/routines,server/src/events,server/src/proactive,server/src/main.ts,server/src/http/server.ts,packages/api-client/src,apps/web/src/pages/automation,apps/web/src/pages/agents,server/tests` | ~24 | W15B-1, W15B-4, W15B-5b（共享 `main.ts` / `pages/agents`；Wave 16 内须在 `W16-1` 后串行合入 `server/src/proactive/workflow-engine.ts`、`server/src/main.ts`、`server/src/http/server.ts`，并与 `W16-3` 串行合入 `server/src/http/server.ts`） | `bun run test:server && bun run test:client` 验证 DLQ 重放与 Zero-LLM `no_agent` 触发；`AutomationPage` 裸 `fetch` 为 0。 |
| **W16-2b** | **清理 24 文件 `proactive/components/` 外壳**：删除未挂载的 `apps/web/src/features/proactive/components/`（24 文件），同步更新 5 个 `proactive-*.test.tsx` 用例指向 `/agents?view=automation` 及 `apps/web/tests/e2e/proactive-governance.spec.ts`（`#/quests?tab=decide` -> `#/inbox`、`#/quests?tab=routines` -> `#/agents?view=automation`）。 | `apps/web/src/features/proactive/components,apps/web/tests` | ~30 | W16-2a（且需 `W15B-5b` 与 `W15B-6` 已合入） | `ls apps/web/src/features/proactive/components` 不存在；`bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W16-3** | **统一 `ChannelGateway` + `ConnectorRegistry`、修复 `/v1/connectors` 与 `/connectors` / `/inbox` 前端收口**：合并 `connectors.ts`、`connectors-office/`、`channels/` 为 `ChannelGateway` + `ConnectorRegistry`（在 `connectors.ts`、`connectors-office/`、`channels/` 保留兼容重导出门面，服务 `office-bridge.ts`、`social/browser-copilot.ts`、`push/`、`packs/`、`steward/`、`core.ts`、`main.ts`）；修复 `channels/connector-routes.ts:61` 混拼响应与 `http/server.ts:1374-1388`；以可配置 `dlp_mode`（`deviceLocked` 强退 `count_only`）取代 `channels/service.ts:5` 硬锁与 `connectors-office/index.ts:85-89` 硬编码；将 `system/` 重复连接器面板合入 `/connectors`（同步 `channels.spec.ts`）；在 `packages/api-client/src/inbox-api.ts` 补齐 `/v1/inbox` 与 `postInboxAction` 消除 `OmnichannelInbox.tsx` L68/L377 裸 `fetch`；收敛 `/inbox`（`OmnichannelInbox` + 保留 `InboxView.tsx` 与 `NeedsYouStrip.tsx` 含 `NeedsYouChip`/`PendingQuestionChip` 作为指向统一 `/inbox` 的薄兼容嵌入）。 | `server/src/connectors.ts,server/src/connectors-office,server/src/channels,server/src/http/server.ts,server/tests,packages/api-client/src/inbox-api.ts,apps/web/src/pages/system,apps/web/src/pages/connectors,apps/web/src/components/inbox,apps/web/src/components/office/NeedsYouStrip.tsx,apps/web/src/pages/bots/InboxView.tsx,apps/web/tests` | ~39 | W15B-3, W15B-4（Wave 16 内须在 `W16-1`、`W16-2a` 之后串行合入 `server/src/http/server.ts`） | 验证 `GET /v1/connectors` 返回纯净 `lares.connector.v2`；SSRF 校验与 `deviceLocked` DLP 降级测试通过；`bun run verify` 通过。 |
| **W16-4a** | **模块化拆分 7,837 行 `server/src/core.ts`**：将领域逻辑拆入 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`，`core.ts` 保留向后兼容门面导出。 | `server/src/core.ts,server/src/goals,server/src/runs,server/src/subagents,server/src/approvals,server/tests` | ~24 | W16-1 | `bun run typecheck && bun run test:server` 全绿，`core.ts` 降为薄门面。 |
| **W16-4b** | **`AgentTeam` + `GroupThread` 收敛、去研发化与垂直特性开关隔离**：合并 `teams/` + `social/` 核心协同（在 `server/src/teams/` 与 `server/src/social/` 保留向后兼容重导出门面，保障 `bots/continuity.ts`、`cli.ts`、`contracts/lares-bot.ts`、`core.ts`、`demo-live.ts`、`demo.ts`、`http/server.ts`、`main.ts`、`mcp.ts`、`panes/index.ts`、`queue/admission-boundary.ts`、`routines/orchestrator.ts`、`routines/setup-routes.ts`、`scenarios/index.ts` 共 14 个次级调用方 100% 类型安全）；移除 `team-playbooks.ts` 强制 `herdr_template`/`worktree_mode` 与 `from-playbook.ts:15-25` 4 席位研发限制；默认关闭并隔离 `server/src/{commerce,media,scenarios}/` 路由特性开关；合并前端 `BotsManagePage` + `TeamsManagePage`（同步更新 `App.tsx` 路由及 `agent-assisted-dialogs.test.tsx`）并移除重复 `BotManagement`。 | `server/src/team-playbooks.ts,server/src/teams,server/src/social,server/src/commerce,server/src/media,server/src/scenarios,server/src/http,server/src/cli.ts,server/src/mcp.ts,server/src/main.ts,server/tests,apps/web/src/pages/bots,apps/web/src/App.tsx,apps/web/tests/unit/agent-assisted-dialogs.test.tsx` | ~30 | W16-4a（且需 `W15B-4` 与 `W15B-5b` 已合入；共享 `main.ts`/`http/server.ts` 须在 `W16-3` 后串行合入） | `bun run db:check && bun run verify` -> `summary.json` `"status": "passed"`。 |

> **Wave 16 波次内串行合入约束**：`W16-1`、`W16-2a`、`W16-3` 与 `W16-4b`（待 `W16-4a` 就绪后）可并行开发，但因共享修改 `server/src/proactive/workflow-engine.ts`（`W16-1` vs `W16-2a`）、`server/src/main.ts`（`W16-1` vs `W16-2a` vs `W16-4b`）与 `server/src/http/server.ts`（`W16-1` vs `W16-2a` vs `W16-3` vs `W16-4b`），合入 `develop` 时必须严格执行 **`W16-1` → `W16-2a` → `W16-3` → `W16-4b`** 串行 rebase 与合并顺序。

#### 4. Wave 17 — P3 生产级治理支柱（归属 `lares-production-governance-v1`）

| 子 PR | 交付范围与目标文件 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 | 客观验收门禁命令 |
|---|---|---|---|---|---|
| **W17-1** | **多用户 Workspace RBAC 与 Standing-Grant 授权账本（`top_level_only`）**：新增 `workspaces`、`workspace_members`、`actor_identities`、`resource_acls`、`assistant_approval_grants`；升级 `server/src/http/auth.ts:119` 并在 `http/server.ts:10,98,438,514,553` 接入 Workspace RBAC `403` 中间件（向下兼容桌面首启默认 Workspace）；落地 `top_level_only`（禁止子 Agent 与 Herdr 写入永久授权）与 `deviceLocked -> ask_mode: 'always'`；在 `/system` 与 `/inbox` 上线吊销台账并更新 `apps/web/tests`。 | `server/src/auth,server/src/http/auth.ts,server/src/http/server.ts,server/src/approvals,server/src/db,server/tests,packages/contracts/src,packages/api-client/src,apps/web/src/pages/system,apps/web/src/components/inbox,apps/web/tests` | ~28 | Wave 16 | 集成测试断言非授权返回 `403`、`top_level_only` 越权阻断及 `deviceLocked` 降级；`bun run db:check && bun run verify` 通过。 |
| **W17-2** | **Pre-Flight 预算预扣、多 Provider 配额与哈希链审计导出**：在 `server/src/usage/` 与 `routines/budgets.ts` 实现原子 Reserve-Commit-Release；扩展 `node/internal/quota/quota.go:18-24` 支持 Claude/Pi/Gemini/Codex 与网关头配额；新建 `server/src/audit/ [NEW]` 为 `assistant_audit_entries` 写入 `prev_hash`/`entry_hash`，在 `http/server.ts:821` 接入 `/v1/audit` 并在 `/system?section=stats` 提供脱敏 `JSONL`/`CSV` 导出及更新 `apps/web/tests`。 | `server/src/usage,server/src/routines/budgets.ts,server/src/audit,server/src/gateway,server/src/http/server.ts,server/src/db,server/tests,node/internal/quota,apps/web/src/pages/audit,apps/web/src/pages/system,apps/web/tests` | ~24 | W17-1（与 `W17-4a` 串行合入 `server/src/db/`、`server/src/http/server.ts`，并与 `W17-4b` 串行合入 `apps/web/src/pages/system/SystemPage.tsx`，推荐先合入 `W17-2`） | `CGO_ENABLED=0 go test -count=1 ./...`（`node/`）；并发扇出预扣阻断超支测试通过；`bun run verify` 通过。 |
| **W17-3** | **类型化 DAG 委派、`DelegationPacket`、`TriageIntake` 与 5s/10s SLA**：升级 `TeamRunGraph`（`capability_tags`、可配置深度、环路守卫、跨运行时）；强制 `DelegationPacket` 隔离与叶子禁派生；收敛现有 `server/src/triage.ts` 至 `server/src/triage/ [NEW]`（保留 `triage.ts` 兼容类型/门面导出供 `cli.ts`/`mcp.ts`/`persistence.ts`/`core.ts` 使用），并在 `http/server.ts:92,1013-1021` 接入 `/v1/triage/*` 与 `/inbox`，同步更新 `apps/web/tests` 单测；在 `FleetHub` 与子代理落盘 5s ACK / 10s Heartbeat 超时转 `unknown`（`reconcile_required`）。 | `server/src/teams,server/src/triage,server/src/triage.ts,server/src/subagents,server/src/fleet,server/src/http/server.ts,server/src/db,server/tests,packages/contracts/src,packages/api-client/src,apps/web/src/components/inbox,apps/web/src/pages/agents,apps/web/tests` | ~30 | W17-1, W17-2（与 `W17-4a` 串行合入 `server/src/db/`、`server/src/http/server.ts`；与 `W17-4b` 串行合入 `apps/web/src/components/inbox/OmnichannelInbox.tsx`） | 5s/10s 超时转 `unknown`（禁止盲重跑）与上下文隔离集成测试通过；`bun run verify` -> `summary.json` `"status": "passed"`。 |
| **W17-4a** | **统一资产治理后端 `AssetAndMemoryService`、`/memory approval` 与跨包契约**：收敛 `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts` 与 `office-bridge.ts:201-225`（`/v1/office/memories`）为 `AssetAndMemoryService`（在旧模块保留向后兼容门面导出，保证 14 个次级服务端调用方零断链）；在 `http/server.ts` 与 `http/asset-library-routes.ts` 接入 `/memory approval on\|off` 与 `POST /v1/assets/resolve` ACL；落地 `lares.asset_registry.v1` 生命周期、`AssetVersionSnapshot`；合并 `packages/client-core/src/asset*.ts`（7 文件，含 `assets.ts` 与 6 个 `asset-*.ts`）并更新 `@pa/contracts`/`@pa/api-client`/`@pa/api-mocks`。 | `server/src/memory,server/src/assets-hub,server/src/skills,server/src/prompts,server/src/artifacts.ts,server/src/office-bridge.ts,server/src/http/server.ts,server/src/http/asset-library-routes.ts,server/src/db,server/tests,packages/contracts/src,packages/client-core/src,packages/api-client/src,packages/api-mocks/src` | ~32 | W15B-2, W17-1（与 `W17-2`、`W17-3` 串行合入 `server/src/db/`、`server/src/http/server.ts`，推荐合入序：`W17-2 -> W17-4a` 或 `W17-3 -> W17-4a`） | `/memory approval` 拦截非受信任写入、`POST /v1/assets/resolve` ACL 阻断及版本回滚服务端与契约测试通过；`bun run typecheck && bun run test:server`。 |
| **W17-4b** | **统一资产治理前端 `/assets`、`/inbox` 与 `MemorySkillStudio`/`SkillAssets` 收敛**：在 `/assets`（`pages/library/`）与 `/inbox`（`components/inbox/`）落地 `/memory approval` 提案 Diff 审阅；收敛 `MemoryVaultPanel` + `MemorySkillStudio`（去除 8 处裸 `fetch` 并同步 `BotsPage.tsx:96,1382`）+ `SkillAssets`（同步 `SystemPage.tsx:17,339`）；更新 `apps/web/tests`（`memory-skill-and-telegram.test.tsx`、`extensions.test.ts`）并同步 `docs/README.md` 与 `docs/architecture/lares-wave15-plus-production-plan.md` 状态记录（如适用）。 | `apps/web/src/pages/library,apps/web/src/pages/bots/MemorySkillStudio.tsx,apps/web/src/pages/bots/BotsPage.tsx,apps/web/src/pages/system/SkillAssets.tsx,apps/web/src/pages/system/SystemPage.tsx,apps/web/src/components/office/MemoryVaultPanel.tsx,apps/web/src/components/inbox,apps/web/tests,docs/README.md,docs/architecture/lares-wave15-plus-production-plan.md` | ~18 | W17-4a（与 `W17-3` 串行合入 `apps/web/src/components/inbox/OmnichannelInbox.tsx`，与 `W17-2` 串行合入 `apps/web/src/pages/system/SystemPage.tsx`，推荐先合入 `W17-2` 与 `W17-3` 再 rebase `W17-4b`） | `node scripts/check-docs.mjs`、`node scripts/check-ui-selectors.mjs` 与 `bun run verify` -> `summary.json` `"status": "passed"`。 |

> **Wave 17 波次内串行合入约束**：`W17-2 -> W17-3` 与 `W17-4a -> W17-4b` 两条分支可在 `W17-1` 合入后并行开发，但共享写入文件须按序串行合入并在合入前基于最新 `develop` rebase：服务端分支 `W17-2` 与 `W17-4a`（及 `W17-3`）串行合入 `server/src/db/` 与 `server/src/http/server.ts`；前端分支 `W17-3` 与 `W17-4b` 串行合入 `apps/web/src/components/inbox/OmnichannelInbox.tsx`（推荐 `W17-3` 先合入，随后 `W17-4b` rebase 合并），且 `W17-2` 与 `W17-4b` 串行合入 `apps/web/src/pages/system/SystemPage.tsx`（推荐先合入 `W17-2` 再 rebase 合入 `W17-4b`）。

#### 5. Wave 18 — P4 移动端伴侣壳、扩展外置与终态加固（归属 `lares-mobile-and-extensions-v1`）

| 子 PR | 交付范围与目标文件 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 | 客观验收门禁命令 |
|---|---|---|---|---|---|
| **W18-1** | **生产级移动端伴侣壳（PWA + Capacitor）**：以 `@pa/client-core` 与 `@pa/ui-kit` 收敛 `apps/mobile/`、`apps/mobile-native/` 与 `apps/web/src/components/mobile/`（保留 `components/mobile/index.ts` 兼容重导出并更新 `apps/web/public` PWA 配置与 `packages/client-core/tests`、`mobile-companion-pwa.test.tsx`）；打通 `apps/mobile-native` 打包 `apps/web/dist`、Web Push + APNs/FCM、生物识别 `HTTP 423` 解锁、E2EE 配对与 `since_seq` 断网续传；保持 `FleetMobile` 严格只读。 | `apps/mobile,apps/mobile-native,apps/web/src/components/mobile,apps/web/src/app-shell/AppShell.tsx,apps/web/public,packages/client-core/src,packages/client-core/tests,packages/ui-kit/src,apps/web/tests` | 27 | W17-1, W17-2, W17-3, W17-4b | `bun run --cwd apps/mobile test && bun run verify` 验证 390px 视口、离线队列与 `FleetMobile` 零写操作。 |
| **W18-2a** | **服务端/节点/Mock `dev-host` 外置（`worktree` / `gitx` / `AcpTeamShowcaseMock`）**：在 `packages/contracts/src/index.ts` 增加扩展能力位并新建 `server/src/extensions/capability-gate.ts [NEW]`；将 `runtime/worktree.ts`、`team-playbooks.ts` 研发剧本外置为显式 `dev-host` 可选适配器边界（在两文件保留插件门控的向后兼容类型与空/门控导出，确保 15 个次级服务端调用方在关闭 `dev-host` 时零回归）；将 `node/internal/gitx/gitx.go`、`node/internal/server`、`node/cmd/lares-node/main.go`（`dev_host_git`）与 `AcpTeamShowcaseMock`（含 `personal-assistant-mock.ts` 与 `packages/api-mocks/src/index.ts:50,93` 解耦）外置。 | `packages/contracts/src/index.ts,server/src/extensions/capability-gate.ts,server/src/runtime/worktree.ts,server/src/team-playbooks.ts,server/src/http/server.ts,node/internal/gitx,node/internal/server,node/cmd/lares-node/main.go,packages/api-mocks/src/acp-team-showcase-mock.ts,packages/api-mocks/src/personal-assistant-mock.ts,packages/api-mocks/src/index.ts,server/tests` | 16 | W16-1, W16-4b, W17-3, W17-4b（Wave 17 治理门禁） | `CGO_ENABLED=0 go test -count=1 ./...`；关闭 `dev-host` 下通用 Agent Team 全流程通过 `bun run test:server`。 |
| **W18-2b** | **Web `GitDiffPane` `dev-host` 外置与机群宿主门控**：新建 `apps/web/src/lib/extension-gate.ts [NEW]`，将 `apps/web/src/pages/fleet/GitDiffPane.tsx` 按 `dev-host` 能力开关外置，并在两个宿主挂载点 `WorkspaceDeck.tsx:23,184` 与 `FleetPaneWorkbench.tsx:13,192` 接入按需/能力门控降级，同步更新 `apps/web/tests`（`git-diff-pane.test.tsx`）。 | `apps/web/src/lib/extension-gate.ts,apps/web/src/pages/fleet/GitDiffPane.tsx,apps/web/src/pages/fleet/WorkspaceDeck.tsx,apps/web/src/pages/fleet/FleetPaneWorkbench.tsx,apps/web/tests` | 6 | W18-2a | `node scripts/check-ui-selectors.mjs` 与 `bun run verify` 验证关闭 `dev-host` 下 `/fleet` 降级正常。 |
| **W18-3a** | **Server 垂直行业模块外置**：复用 `server/src/extensions/capability-gate.ts` 外置 `server/src/{commerce,media,scenarios}/`，裁剪/门控 `cli.ts`/`mcp.ts`、`http/server.ts` 以及全部 7 个直接静态调用方（`main.ts:22`、`db/schema.ts:379`、`office-bridge.ts:19`、`onboarding/routes.ts:4`、`runtime/native-tools.ts:9`、`demo-live.ts:5`、`panes/index.ts:5-8`）。 | `server/src/extensions/capability-gate.ts,server/src/commerce,server/src/media,server/src/scenarios,server/src/cli.ts,server/src/mcp.ts,server/src/http/server.ts,server/src/main.ts,server/src/db/schema.ts,server/src/office-bridge.ts,server/src/onboarding/routes.ts,server/src/runtime/native-tools.ts,server/src/demo-live.ts,server/src/panes/index.ts,server/tests` | 23 | W16-4b, W17-3, W17-4a, W17-4b, W18-2a（与 `W17-4a` 串行合入 `office-bridge.ts`/`http/server.ts`，与 `W18-2a` 串行合入 `capability-gate.ts`/`http/server.ts`） | `bun run typecheck && bun run test:server` 验证默认关闭垂直插件时 HTTP/CLI/MCP 核心通路正常。 |
| **W18-3b** | **Web 重视觉与垂直插件外置**：基于 `apps/web/src/lib/extension-gate.ts` 将 `OfficeScene.tsx` 与 `apps/web/src/lib/iso-scene.ts`（`three`/`@types/three`，同步更新 `AuditPage.tsx`、`TeamInspector.tsx`）设为默认关闭按需加载；将 `library/photos/`、`library/spatial/`（同步更新 `AssetPreview.tsx`、`AssetsBrowser.tsx`、`AssetResults.tsx`、`AssetRows.tsx`）、`components/market/`（`BotsPage.tsx` 并同步重锚定 `e2e/bots-persona-market.spec.ts` 至 `/bots` 抽屉 + `vertical_commerce` 开关）、`components/media/`（`AssetsBrowser.tsx`、`AigoraOAuthCallbackPage.tsx`）及 3 处散落媒体调用（`ThreadComposer.tsx:51`、`InlineMediaCard.tsx:75`、`BotChat.tsx:572,602`）迁出主包或置于可选插件边界后。 | `apps/web/src/lib/extension-gate.ts,apps/web/src/lib/iso-scene.ts,apps/web/src/pages/audit/OfficeScene.tsx,apps/web/src/pages/audit/AuditPage.tsx,apps/web/src/pages/bots/TeamInspector.tsx,apps/web/src/pages/bots/BotsPage.tsx,apps/web/src/pages/bots/BotChat.tsx,apps/web/src/components/ThreadComposer.tsx,apps/web/src/components/bots/InlineMediaCard.tsx,apps/web/src/pages/library/photos,apps/web/src/pages/library/spatial,apps/web/src/pages/library/AssetPreview.tsx,apps/web/src/pages/library/AssetsBrowser.tsx,apps/web/src/pages/library/AssetResults.tsx,apps/web/src/pages/library/AssetRows.tsx,apps/web/src/components/market,apps/web/src/components/media,apps/web/src/pages/auth/AigoraOAuthCallbackPage.tsx,apps/web/tests` | 42 | W16-4b, W17-4b, W18-2b（创建 `apps/web/src/lib/extension-gate.ts [NEW]`）, W18-3a | 主包体积与依赖检查通过；`node scripts/check-ui-selectors.mjs` 与 `bun run verify` 通过。 |
| **W18-4** | **`App.tsx` 重定向表裁剪与终态全仓加固**：按 [ADR 0009](../adr/0009-ia-5-plus-1-convergence.md) 裁剪 `App.tsx:90,112-136` 至最小兼容集并同步重锚定 `e2e-axe-matrix` 受影响用例（`contrast-axe`、`viewport-matrix`、`four-state`、`reduced-motion`、`workbench-perf`、`lares-daily-v4.spec.ts`、`bots-v4-contract.spec.ts`）；跑通 `workbench-ia.md` < 20ms 帧预算基准、`bun run build && bun run build:desktop`（`CGO_ENABLED=0`，零暂存构建产物）、只读 Go `node/`+`desktop/` 校验及全量 `bun run verify`。 | `apps/web/src/App.tsx,apps/web/tests/e2e,docs/adr/0009-ia-5-plus-1-convergence.md,docs/architecture/lares-wave15-plus-production-plan.md,docs/README.md` | 12 | W18-1, W18-2a, W18-2b, W18-3a, W18-3b | `(cd node && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)` 与 `node desktop/build.mjs --prepare && (cd desktop && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)`（严禁 `-race`）；`node scripts/check-docs.mjs && bun run build && bun run build:desktop && bun run verify` -> 终态 `temp/integration-test-runs/<run-id>/summary.json`（`"status": "passed"`）。 |

---

### 3.3 `AGENTS.md` 八项硬性不变量合规核验矩阵

| # | `AGENTS.md` 硬性不变量 | Wave 15+ 架构与排期合规设计 |
|---|---|---|
| **1** | **禁止运行 `-race` 检测** | 所有 Go 构建与测试（`W15A-2`、`W15B-1`、`W17-2`、`W18-2a`、`W18-4`）一律强制使用 `CGO_ENABLED=0 go test -count=1 ./...` 与 `go vet ./...`，严禁 `go test -race`；并在 `W15A-2` 明确覆盖外部 `herdr-worktree-parallel-delivery` Skill 中的通用 `-race` 示例。 |
| **2** | **禁止重型编辑器 / IDE 壳（含定向豁免）** | `PromptComposer`、`CenteredAgentBar`、`ThreadChatView`、资产 Diff 审阅与 `GitDiffPane` 严禁引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；唯一例外严格限定在 `apps/web/src/pages/fleet/XtermTerminalView.tsx` 按需懒加载 `@xterm/xterm` + 官方终端 addon 且永久保留 `TerminalView.tsx` 栅格逃生口。 |
| **3** | **`lares-node` 零监听端口** | `node/cmd/lares-node/main.go` 维持 `serve --stdio`（`lares.node.v1` NDJSON，4 MiB 帧上限），零 TCP/UDP/Unix 监听端口；端口转发隧道默认仅限回环地址 `127.0.0.1` / `::1`。 |
| **4** | **预览 Origin 隔离与敏感情境阻断** | 预览转发严禁暴露 Hub 主站 `pa_session` Cookie 或 `localStorage`；`node/internal/fsx`、`desktop/localbridge.go` 与 `ChannelGateway` DLP 策略双层默认阻断 `.ssh/`、`.env*`、`*.pem`、`*.key`；`lares://asset/<ref>` 绝不泄漏宿主机路径。 |
| **5** | **UI 样式门禁（`check-ui-selectors.mjs`）** | 全部前端页面改造严格复用 `@pa/ui-kit` 与 `@pa/tokens`，零额外 `.css` 文件（`@xterm/xterm` 豁免除外）、零裸 CSS 选择器、零硬编码 hex 颜色、零原生 `<select>`。 |
| **6** | **Fail-Closed 与未知不归零** | 统一 `isMockRequested()` 门控与 `'agent_team_ops'` 默认场景，非 `?mode=mock` 禁止假数据回退并由 `TransportResult<T>` 显式报错；`Goal` 完成必须签发 `ExecutionReceipt`（`CompletionEvidence`）；5s/10s SLA 或断连产生的 `unknown` 只能走只读 `reconcile` 对账，禁止盲重跑；`/memory approval` 与 `top_level_only` 强制拦截非受信任写入与越权授权。 |
| **7** | **集成证据脱敏落盘** | 每个波次/子 PR 验收统一通过 `node scripts/run-verification.mjs` 在 `temp/integration-test-runs/<run-id>/` 输出脱敏 `summary.json`（`"status": "passed"`）、`command.txt`、`stdout.log`、`stderr.log`、`env.json` 与 `artifacts/`。 |
| **8** | **受保护分支与写域门禁** | `develop` 受保护禁止直推；每个子 PR 均在 `LARES_WRITE_SCOPE` 与 `<= 50` 暂存路径限制下经过 `.githooks/pre-commit`（`scripts/check-staged.mjs`）与 `node scripts/check-docs.mjs` 核验后走 PR 合流。 |

---

### 3.4 统一验收门禁命令集

Wave 15+ 实施各子 PR 时，按变更涉及面组合执行以下确定性门禁命令（全部禁止 `-race`）：

1. **文档元数据与索引门禁**：
   ```bash
   node scripts/check-docs.mjs
   ```
2. **UI 样式与选择器门禁**：
   ```bash
   node scripts/check-ui-selectors.mjs
   ```
3. **Go 静态构建与测试（`node/` 与 `desktop/`，严禁 `-race`）**：
   ```bash
   (cd node && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)
   node desktop/build.mjs --prepare && (cd desktop && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)
   ```
4. **全仓一体化验证与脱敏集成证据落盘**：
   ```bash
   bun run verify
   # 核验输出目录 temp/integration-test-runs/<run-id>/summary.json 中 "status": "passed"
   ```
5. **OpenSpec 严格规格校验（适用于 Wave 15–18 关联 change）**：
   ```bash
   for c in lares-wave15-closeout-and-herdr-bridge-v1 lares-control-plane-convergence-v1 lares-production-governance-v1 lares-mobile-and-extensions-v1; do
     openspec validate "$c" --strict --no-interactive
   done
   ```
