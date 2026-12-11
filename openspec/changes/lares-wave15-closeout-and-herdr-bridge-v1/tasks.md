# 任务：Lares Wave 15 Closeout and Herdr Bridge v1

> **实施铁律**：每个子 PR 均须设置 `LARES_WRITE_SCOPE` 且严格控制单次暂存路径 **`<= 50`**（遵循 `scripts/check-staged.mjs`）；所有 Go 校验强制执行 `CGO_ENABLED=0 go test -count=1 ./...`（**严禁 `-race`**），桌面端 Go 测试前必须执行 `node desktop/build.mjs --prepare`；UI 改造必须通过 `node scripts/check-ui-selectors.mjs`；全仓集成验证通过 `node scripts/run-verification.mjs` / `bun run verify` 落盘脱敏 `temp/integration-test-runs/<run-id>/summary.json`（`"status": "passed"`）。标的尚不存在于 `origin/develop@a2afc3a` 的新增文件统一标注 `[NEW]`。

---

## Wave 15A-1：Web P0 死残留清除与过期内部路由修复（~31 paths，前置：M1 `ADR 0009`）

- `LARES_WRITE_SCOPE`: `apps/web/src/components/apparatus,apps/web/src/pages/fleet/HostManagementView.tsx,apps/web/src/app-shell,apps/web/src/auth/auth-client.ts,apps/web/src/pages/guide,apps/web/src/pages/plugin-pages/PageHost.tsx,apps/web/src/pages/bots,apps/web/src/pages/audit/DecideCards.tsx,apps/web/src/pages/library/AssetHubPanel.tsx,apps/web/src/pages/library/asset-actions.ts,apps/web/src/features/proactive/components/OutcomeReportPanel.tsx,apps/web/src/components/office/NeedsYouStrip.tsx,apps/web/src/components/RunReplayView.tsx,apps/web/src/components/market/MarketSummonDrawer.tsx,apps/web/src/lib,apps/web/public,apps/web/tests`

- [ ] `W15A-1.1` 物理删除未跟踪构建残留 `packages/bff-client/`（0 Git 跟踪路径，不占暂存配额）及死组件目录 `apps/web/src/components/apparatus/`（5 文件）与 `apps/web/tests/unit/apparatus-stage.test.tsx`，清除 `apps/web/src/pages/fleet/HostManagementView.tsx:179` 的过期 `GlobalBotDock` 注释。
- [ ] `W15A-1.2` 按 `ADR 0009` 修复 `apps/web/src/app-shell/mobile-tabs.ts:4,6-12,20`（`PRIMARY_TAB_KEYS = ['inbox', 'bots', 'agents', 'assets'] as const`、`MOBILE_DOCK_ORDER = ['inbox', 'bots', 'agents', 'assets', 'nodes']`），同步将 `AppShell.tsx:132` 的 `needsYou` 角标切至 `inbox`；修复 `ShellSidebar.tsx:159,184`（`herdr -> lares` 切换至 `/inbox` 并移除 `workbench` 分支）与 `Hotbar.tsx:77`（`case 'inbox' -> navigate('/inbox')`）。
- [ ] `W15A-1.3` 清理全站 PWA 与内部组件过期路由：`apps/web/public/manifest.webmanifest:25`、`apps/web/public/sw.js:87,124`、`apps/web/src/auth/auth-client.ts:41`（`#/inbox`）、`GuidePage.tsx:50,54,68,78,92,145,171,315`、`PageHost.tsx:71`、`NeedsYouStrip.tsx:45,62,87`、`RunReplayView.tsx:85`、`ThreadMoreMenu.tsx:28`、`notify-center.ts:90,117,132,165,180`、`notify.ts:11,39`、`BotDialogs.tsx:795`、`BotManagement.tsx:232`、`BotsPage.tsx:1328,2194`、`MarketSummonDrawer.tsx:123`、`DecideCards.tsx:107,185`、`AssetHubPanel.tsx:339,345`（`/assets?lens=gallery`）、`asset-actions.ts:149`、`OutcomeReportPanel.tsx:112`、`BotProfilePage.tsx:90`、`hotbar-actions.ts:34`、`bots-route.ts:72`、`side-pane.ts:46,114`、`thread-attention.ts:112`、`event-cues.ts:36,40-41`（统一至 `/inbox`、`/bots?view=manage`、`/agents`、`/agents?run=...`、`/assets?lens=gallery`）。
- [ ] `W15A-1.4` 同步更新并运行单测/门禁：`mobile-tabs.test.ts`、`mobile-companion-pwa.test.tsx`、`system-guide-polish-g.test.tsx`、`work-and-assets-polish.test.tsx:414`、`page-slots.test.tsx`、`dispatch-inbox-row.test.tsx`、`fixed-notice-bar.test.tsx`、`proactive-notices.test.tsx`、`bots-persona-market.test.ts`、`side-pane.test.tsx`、`event-cues.test.ts`。验收：`rg -n "GlobalBotDock|components/apparatus|['\"\`#](/workbench|/dispatch|/market|/media|/quests\?tab=decide)" apps/web/src apps/web/public -g '!App.tsx'` 返回空；`node scripts/check-ui-selectors.mjs` 通过；`bun run verify` 输出 `summary.json` `"status": "passed"`。

---

## Wave 15A-2：桌面胶囊默认路由与 Go `lares-node` `herdr agent attach` 修复（~6 paths，无前置依赖）

- `LARES_WRITE_SCOPE`: `desktop/capsule.go,desktop/capsule_test.go,node/internal/herdr/attach_unix.go,node/internal/server/raw_stream_test.go`

- [ ] `W15A-2.1` 修复 `desktop/capsule.go:107` `sanitizeCapsuleRoute("")`（`"/dispatch"` → `"/inbox"`），并同步更新 `desktop/capsule_test.go:254` `QuickDispatchHandoff` 断言为 `"/inbox"`。
- [ ] `W15A-2.2` 修复 `node/internal/herdr/attach_unix.go:153`，将 `exec.Command(resolvedBin, "attach", "--pane", paneID)` 改为执行 `herdr agent attach <target>`（支持可选 `--takeover`），并保持 `serve --stdio` 零监听端口与仅终止 attach 子进程的清理契约。
- [ ] `W15A-2.3` 将 `node/internal/server/raw_stream_test.go:242` 的假 Python `--pane` 脚本替换为真实参数向量（`agent attach <target> [--takeover]`）与子进程隔离清理契约测试。
- [ ] `W15A-2.4` 执行 Go 静态检查与无 `-race` 测试。验收：`node desktop/build.mjs --prepare && (cd node && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...) && (cd desktop && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)`（严禁 `-race`）；`bun run verify` 输出 `summary.json` `"status": "passed"`。

---

## Wave 15B-1：Lane 1 — `FleetHerdrCoreClient` 持久化与 `lares-node` `Resize`/`gitx` 解耦（~18 paths，前置：`W15A-2`）

- `LARES_WRITE_SCOPE`: `server/src/main.ts,server/src/core.ts,server/src/db,server/src/runtime,server/tests,node/internal/herdr/herdr.go,node/internal/server`

- [ ] `W15B-1.1` 在 `server/src/db/`（`schema.ts` / `migrate.ts` 或 `FleetStore` `fleet_docs` `kind: 'herdr_binding'`）落盘 `(owner_ref, terminal_id) -> (parent_terminal_id, template_name, labels)` 持久化存储，升级 `server/src/runtime/fleet-herdr-client.ts` 启动水合与先写库后更新缓存。
- [ ] `W15B-1.2` 将 `server/src/main.ts:60` 切换为 `FleetHerdrCoreClient`；移除 `main.ts:175-187` 的 `startHerdrWorkspaceSync` 并改令 `AcpHerdrMirror` 订阅 `FleetHub` 节点投影；移除 `herdr-core.ts:438,893` 与 `core.ts:79,2390` 的 `SocketHerdrCoreClient` 分支，并在 `herdr-workspace.ts` 保留 `diagnoseLocalHub`、`probeLocalHerdr`、`resolveHerdrWorkspaceSocket` 与 `HERDR_ALLOWED_KEYS` 供 `onboarding/routes.ts:6` 与 `office-bridge.ts:2` 兼容调用。
- [ ] `W15B-1.3` 修改 `node/internal/herdr/herdr.go:507-524` `Resize()` 停止向 `pane.resize` 发送 `cols`/`rows`，直接返回 `proto.CodeUnsupported` 以确保精确尺寸同步走 `pty_mode="raw"`（`executor.Native` `TIOCSWINSZ`）；在 `node/internal/server/server.go:101` 将 `"worktree"`、`"git.bundle"`、`"git.diff"` 封装为可选 `dev_host_git` 能力标记。
- [ ] `W15B-1.4` 补齐 `server/tests/` 重启持久化绑定与 `FleetHerdrCoreClient` 单测，及 `node/` `Resize`/`dev_host_git` 单测。验收：`rg -n "SocketHerdrCoreClient|HerdrWorkspaceSync" server/src` 为空；`(cd node && CGO_ENABLED=0 go test -count=1 ./... && go vet ./...)`；`bun run db:check && bun run verify` 输出 `summary.json` `"status": "passed"`。

---

## Wave 15B-2：Lane 2a — 跨包契约、`TransportResult<T>` 与 Mock 基座补齐（~20 paths，前置：`W15A-1`）

- `LARES_WRITE_SCOPE`: `packages/contracts/src,packages/contracts/tests,packages/api-client/src,packages/api-client/tests,packages/api-mocks/src,packages/api-mocks/tests,packages/dsh-plugin`

- [ ] `W15B-2.1` 新增 `packages/contracts/src/asset-registry.ts [NEW]`（`lares.asset_registry.v1`：8 类 `UnifiedAssetKind`、4 态生命周期、`AssetAclGrant`、`AssetVersionSnapshot`、独立 `starred`/`rating`、`write_gate_required`）；扩展 `packages/contracts/src/asset-uri.ts:92` `ASSET_REF_RE` 与 `LARES_ASSET_URI_RE` 支持 `skl|mem|app|tpl|preset|cpk` 与 `@<version_id>`，并在 `packages/contracts/src/index.ts` 导出；核验 `connectors-v2.ts:21-33` 规范 10 态 `CONNECTOR_HEALTH_STATES`（`ready`、`unconfigured`、`unauthorized`、`expired_token`、`rate_limited`、`degraded`、`unreachable`、`reconcile_required`、`disabled`、`unknown`）。
- [ ] `W15B-2.2` 在 `packages/api-client/src/` 导出统一判别联合 `TransportResult<T>`；新增 `packages/api-client/src/connectors-api.ts [NEW]`（`ConnectorsTransport`）与 `packages/api-client/src/runtime-config-api.ts [NEW]`（`RuntimeConfigTransport`，镜像 `/v1/runtimes/pi/config`、`/v1/runtimes/acp/auth-status`、`/v1/runtimes/acp/:runtime_ref/login`、`/v1/kernel/jev-policy`）。
- [ ] `W15B-2.3` 新增 `packages/api-mocks/src/runtime-config-mock.ts [NEW]`（`MockRuntimeConfigTransport`）；将 `packages/api-mocks/src/index.ts:56` 默认场景从 `'acp_team_showcase'` 切换为 `'agent_team_ops'`；统一导出 `isMockRequested()` / `isMockModeEnabled()`。
- [ ] `W15B-2.4` 为 `asset-registry.ts [NEW]`、`asset-uri.ts`、`connectors-api.ts [NEW]`、`runtime-config-api.ts [NEW]` 与 `runtime-config-mock.ts [NEW]` 增补单元测试，并回归验证 `packages/dsh-plugin`。验收：`bun run typecheck && bun run --cwd packages/dsh-plugin test && bun run test` 通过；`rg -n "acp_team_showcase" packages/api-mocks/src/index.ts` 为空。

---

## Wave 15B-3：Lane 2b — 连接器与运行时配置前端迁移（~19 paths，前置：`W15B-2`）

- `LARES_WRITE_SCOPE`: `apps/web/src/pages/connectors/ConnectorsPage.tsx,apps/web/src/context/WorkbenchContext.tsx,apps/web/src/lib/transport-mode.ts,apps/web/src/components/composer-toolbar,apps/web/src/components/plans/plan-store.ts,apps/web/src/pages/system/SystemPage.tsx,apps/web/src/features/proactive/store.ts,apps/web/tests`

- [ ] `W15B-3.1` 迁移 `apps/web/src/pages/connectors/ConnectorsPage.tsx`（消除 9 处裸 `fetch()`）至 `ConnectorsTransport`（在 `apps/web/src/lib/transport-mode.ts` 通过 `select(...)` 注册 `createConnectorsTransport` 与 `createRuntimeConfigTransport`），严格执行非 `?mode=mock` Fail-Closed `<ErrorState>` 与 `reconcile_required`/`unknown` 锁定盲重发。
- [ ] `W15B-3.2` 改造 `WorkbenchContext.tsx:1515-1536` `listConnectors`/`probeConnector` 返回 `TransportResult<T>`（消除静默 `return null`）；统一 `WorkbenchContext.tsx:267-268`（默认场景 `'agent_team_ops'`）、`plan-store.ts:232`、`SystemPage.tsx:169`、`proactive/store.ts:67` 改调 `isMockRequested()`。
- [ ] `W15B-3.3` 从 `apps/web/src/components/composer-toolbar/EngineModelConfigPopover.tsx:94-161,351-527` 彻底剥离内联 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY` 与 6 处裸 `fetch()`，接入 `RuntimeConfigTransport` + `MockRuntimeConfigTransport`；将 `EngineModelConfigPopover` 与 `RuntimeModelPicker`（`apps/web/src/components/composer-toolbar/pickers.tsx:30-82`）分层收敛为 `ComposerEngineCapsule` + `EngineAdvancedSettingsDialog`。
- [ ] `W15B-3.4` 同步更新并运行 `w14-connectors-failclosed.test.tsx`、`composer-runtime-picker.test.tsx`、`w11-bot-hero-pi-acp-login-jev.test.tsx`、`w12-macos-e2e-gate.spec.ts` 与新增 `TransportResult<T>` 错误态单测。验收：`rg -n "MOCK_PI_CONFIG|MOCK_ACP_ITEMS|MOCK_JEV_POLICY" apps/web/src` 返回空；`node scripts/check-ui-selectors.mjs` 通过；`bun run verify` 输出 `summary.json` `"status": "passed"`。

---

## Wave 15B-4：Lane 3a — `5+1` IA、三层输入器终态与 `LibraryPage` 收尾（~27 paths，前置：M1 `ADR 0009` + `W15B-3`）

- `LARES_WRITE_SCOPE`: `apps/web/src/App.tsx,apps/web/src/app-shell/scenes.ts,apps/web/src/components/bots/CenteredAgentBar.tsx,apps/web/src/components/composer,apps/web/src/components/ThreadComposer.tsx,apps/web/src/pages/fleet/ThreadChatView.tsx,apps/web/src/pages/library,apps/web/src/pages/bots/genome,packages/ui-kit/src/bots.tsx,apps/web/tests`

- [ ] `W15B-4.1` 按 `ADR 0009` 更新 `apps/web/src/app-shell/scenes.ts:47-58` 锁定严格 `5+1`（`automation` 并入 `agents` `also: ['/automation']`，从 `bots.also` 移除 `/fleet`、`/machines`）；更新 `apps/web/src/App.tsx:89,90,112-137` 将 `index`/`*` 与 `workbench`/`dispatch`/`today`/`approvals` 切至 `/inbox`，`runs/:ref` 切至 `/agents?run=:ref`；同步更新 `scenes-navigation.test.ts`、`w8-automation-kernel-ui.test.tsx`、`lares-ia.spec.ts` 与 `steward.spec.ts`（`nav-dispatch` -> `nav-inbox`）。
- [ ] `W15B-4.2` 将 `apps/web/src/components/bots/CenteredAgentBar.tsx:1106` 原生 `<textarea>` 迁移至 `<PromptComposer layoutVariant="floating" />` 并接入 `apps/web/src/components/composer/useComposerSession.ts`；将 `:514-521` 的 `needs_confirmation` 与 `unknown` 接通共享 `@pa/ui-kit` `<ConfirmDialog>` 与 `runReconcile`，接入上传/排队并更新 `w14-composer-unification.test.tsx`。
- [ ] `W15B-4.3` 将 `apps/web/src/pages/fleet/ThreadChatView.tsx:535` 脱离 `packages/ui-kit/src/bots.tsx:431` 旧 `Composer`，切至 `ThreadComposer`（`compact`）或 `PromptComposer` + `useComposerSession.ts`；在 `packages/ui-kit/src/bots.tsx:431` 为 `Composer` 标注 `@deprecated`（或同步将 `mobile-390-audit.test.tsx:13,211` 迁至 `PromptComposer`）。
- [ ] `W15B-4.4` 完成 `LibraryPage` 收尾：`AssetsBrowser.tsx:204` 用持久化 `starred` 替换内存 `localFavorites`；删除 `:1279` 重复 `assets-tag-input` 保留 `AssetInspector` 单一入口；`AssetSideView.tsx:7` 与 `GenomeWorkshop.tsx:11` 退役 1000 条全量 `useAssetData` 改为按需解析/分页；修复 `useSpatialAssets.ts:84` 空 `content_path` 伪装产物注入；更新 `assets*.spec.ts`/`media.spec.ts` 携带 `?lens=gallery`，并修复基线 `apps/web/tests/unit/bots-teams-group.test.tsx`（`#/teams`）回归。
- [ ] `W15B-4.5` 验证文档一致性与全仓门禁：`docs/adr/0009-ia-5-plus-1-convergence.md`、`docs/architecture/lares-wave15-plus-production-plan.md` 与 `docs/README.md` 与实现对齐。验收：`node scripts/check-docs.mjs && node scripts/check-ui-selectors.mjs && bun run verify` -> `summary.json` `"status": "passed"`。

---

## Wave 15B-5a：Lane 3b1 — `todo/` + `tasks/` 合并阶段一：模型统一、内部模块迁移与 15 处 `../todo/` 重写（~41 paths，前置：`W15A-1`）

- `LARES_WRITE_SCOPE`: `packages/client-core/src/todo-board.ts,packages/client-core/src/todo-stats.ts,packages/client-core/src/todo-views.ts,apps/web/src/components/tasks`

- [ ] `W15B-5a.1` 在 `packages/client-core/src/todo-board.ts`、`todo-stats.ts`、`todo-views.ts`（3 文件）收敛共享任务视图模型，并将 `apps/web/src/components/todo/` 全部 23 个模块（与 `components/tasks/` 0 文件名重叠）迁入 `apps/web/src/components/tasks/` 同时服务 `QuickBoard`、`TaskEditorHost`（`AppShell`）与 `BotTasksTab`。
- [ ] `W15B-5a.2` 更新 `apps/web/src/components/tasks/` 内全部 15 个文件（`AgendaView.tsx`、`CalendarView.tsx`、`DescribeView.tsx`、`ListView.tsx`、`ProjectSettings.tsx`、`TableView.tsx`、`TaskBatchBar.tsx`、`TaskDagPlanView.tsx`、`TaskFormView.tsx`、`TaskSidebar.tsx`、`TaskViewHost.tsx`、`TimelineView.tsx`、`table-cells.tsx`、`task-drag.tsx`、`task-model.ts`）的相对 `../todo/...` 导入为 `components/tasks/` 本地导入。验收：`rg -l "\.\./todo/" apps/web/src/components/tasks` 返回空；`bun run typecheck && bun run test:client` 全绿。

---

## Wave 15B-5b：Lane 3b2 — `todo/` + `tasks/` 合并阶段二：11 外部源码与 10 单测迁移（21 paths，前置：`W15B-5a`）

- `LARES_WRITE_SCOPE`: `apps/web/src/app-shell/AppShell.tsx,apps/web/src/app-shell/Hotbar.tsx,apps/web/src/app-shell/QuickBoard.tsx,apps/web/src/app-shell/ShellSidebar.tsx,apps/web/src/app-shell/side-pane-registry.tsx,apps/web/src/pages/agents/AgentsPage.tsx,apps/web/src/pages/agents/DispatchDesk.tsx,apps/web/src/pages/agents/QuickAssign.tsx,apps/web/src/pages/audit/TasksStatsTab.tsx,apps/web/src/pages/bots/BotTasksTab.tsx,apps/web/src/features/proactive/components/OutcomeReportPanel.tsx,apps/web/tests/unit/agents-lane-linkage.test.tsx,apps/web/tests/unit/agents-lane-workcard.test.tsx,apps/web/tests/unit/references.test.tsx,apps/web/tests/unit/task-dag-and-draft.test.tsx,apps/web/tests/unit/task-editing.test.ts,apps/web/tests/unit/todo-card.test.tsx,apps/web/tests/unit/todo-groups-tags.test.ts,apps/web/tests/unit/todo-kanban.test.ts,apps/web/tests/unit/todo-quick-add.test.ts,apps/web/tests/unit/ui-polish-claude.test.tsx`

- [ ] `W15B-5b.1` 将全部 11 个外部源文件（`AppShell.tsx`、`Hotbar.tsx`、`QuickBoard.tsx`、`ShellSidebar.tsx`、`side-pane-registry.tsx`、`AgentsPage.tsx`、`DispatchDesk.tsx`、`QuickAssign.tsx`、`TasksStatsTab.tsx`、`BotTasksTab.tsx`、`OutcomeReportPanel.tsx`）的 `components/todo` 导入迁移至 `apps/web/src/components/tasks/`。
- [ ] `W15B-5b.2` 将全部 10 个对应单测文件（`agents-lane-linkage.test.tsx`、`agents-lane-workcard.test.tsx`、`references.test.tsx`、`task-dag-and-draft.test.tsx`、`task-editing.test.ts`、`todo-card.test.tsx`、`todo-groups-tags.test.ts`、`todo-kanban.test.ts`、`todo-quick-add.test.ts`、`ui-polish-claude.test.tsx`）迁移至 `components/tasks/` 路径。验收：`rg -l "(\.\./todo/|components/todo)" apps/web/src apps/web/tests -g '!apps/web/src/components/todo/**'` 返回空；`bun run test:client` 全绿；`node scripts/check-ui-selectors.mjs` 通过。

---

## Wave 15B-6：Lane 3c — `todo/` + `tasks/` 合并阶段三：物理删除 `components/todo/`（23 paths，前置：`W15B-5b`）

- `LARES_WRITE_SCOPE`: `apps/web/src/components/todo`

- [ ] `W15B-6.1` 物理删除 `apps/web/src/components/todo/` 全部 23 个 Git 跟踪文件（单次暂存路径数 = 23 <= 50）。
- [ ] `W15B-6.2` 执行全仓最终门禁与脱敏集成证据落盘。验收：`ls apps/web/src/components/todo` 不存在；`node scripts/check-docs.mjs && node scripts/check-ui-selectors.mjs && bun run verify` 输出 `temp/integration-test-runs/<run-id>/summary.json`（`"status": "passed"`）。
