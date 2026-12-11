# Lares Wave 15 Closeout and Herdr Bridge v1

## Why

基于 `origin/develop@a2afc3a`（已合入 PR #76 五篇基线文档及 Wave 14 PR #77–#79 首批切片），全仓静态与运行态核验确认 Wave 14 之后仍存在两批必须优先收尾的 P0/P1 阻断项（详见 `docs/architecture/lares-wave15-plus-production-plan.md` 与 `docs/adr/0009-ia-5-plus-1-convergence.md`）：

1. **P0 死残留、失效路由与节点/桌面 CLI 协议失配（Wave 15A）**：
   - `packages/bff-client/` 磁盘仍残留 178 个未跟踪构建产物；`apps/web/src/components/apparatus/`（5 文件 + 孤立单测）与 `HostManagementView.tsx:179` 仍残留旧死组件引用。
   - `apps/web/src/app-shell/mobile-tabs.ts:4,20` 仍将首项指向已退场的 `'workbench'`，导致移动端 `splitTabs().primary` 仅剩 3 项；`ShellSidebar.tsx:159,184`、`Hotbar.tsx:77`、`GuidePage.tsx:50,54,68,78,92,145,171,315`、`PageHost.tsx:71`、`BotProfilePage.tsx:90`、`auth-client.ts:41`、`NeedsYouStrip.tsx`、`RunReplayView.tsx:85`、`ThreadMoreMenu.tsx:28`、`notify-center.ts`、`notify.ts`、`BotDialogs.tsx:795`、`BotManagement.tsx:232`、`BotsPage.tsx:1328,2194`、`MarketSummonDrawer.tsx:123`、`DecideCards.tsx:107,185`、`AssetHubPanel.tsx:339,345`、`asset-actions.ts:149`、`OutcomeReportPanel.tsx:112`、`hotbar-actions.ts:34`、`bots-route.ts:72`、`side-pane.ts:46,114`、`thread-attention.ts:112`、`event-cues.ts:36,40-41` 及 PWA 清单（`manifest.webmanifest:25`、`sw.js:87,124`）仍硬编码失效的 `/workbench`、`/dispatch`、`/market`、`/media`、`/quests?tab=decide` 或 `/runs/:ref`。
   - `desktop/capsule.go:107` 的 `sanitizeCapsuleRoute("")` 仍返回 `"/dispatch"`。
   - `node/internal/herdr/attach_unix.go:153` 仍执行与 `herdr 0.9.5` 不兼容的 `herdr attach --pane <id>`，且 `node/internal/server/raw_stream_test.go:242` 使用假 Python 脚本遮掩真实协议；外部参考流中的 `-race` 示例亦与 `AGENTS.md` 硬性禁令冲突，需在仓内门禁明确覆盖禁止。
2. **P1 Herdr 执行解耦、契约/Mock 缺口与前端收敛未完项（Wave 15B）**：
   - `server/src/main.ts:60` 仍启用直连本地 socket 的 `SocketHerdrCoreClient`，`main.ts:175-187` 仍运行 `startHerdrWorkspaceSync`，`core.ts:79,2390` 仍写死 `instanceof SocketHerdrCoreClient`，而 `FleetHerdrCoreClient` 尚无持久化绑定表；`node/internal/herdr/herdr.go:507-524` `Resize()` 仍向 `pane.resize` 传递无效 `cols/rows`；`node/internal/server/server.go:101` 仍无条件声明 `worktree` / `git.bundle` / `git.diff`。
   - `@pa/contracts` 缺少 `asset-registry.ts [NEW]`（`lares.asset_registry.v1`）与扩展后的 `asset-uri.ts:92` `ASSET_REF_RE`；`@pa/api-client` 缺少 `connectors-api.ts [NEW]`、`runtime-config-api.ts [NEW]` 与 `TransportResult<T>`，致使 `ConnectorsPage.tsx`（9 处）与 `EngineModelConfigPopover.tsx`（6 处）仍裸调 `fetch()`、`WorkbenchContext.tsx:1515-1536` 仍静默 `return null`；`@pa/api-mocks` 缺少 `runtime-config-mock.ts [NEW]`，默认场景仍为 `'acp_team_showcase'`，且 `isMockRequested` 判定分散。
   - `apps/web/src/app-shell/scenes.ts:47-58` 仍存在 6 个 `'main'` 槽位（未将 `automation` 并入 `agents`），`App.tsx:89,137` 默认仍跳 `/bots`；`CenteredAgentBar.tsx:1106` 仍为原生 `<textarea>` 且缺少 `<ConfirmDialog>` 与 `runReconcile`；`ThreadChatView.tsx:535` 仍挂载 `@pa/ui-kit/src/bots.tsx:431` 旧 `Composer`；`EngineModelConfigPopover` 与 `RuntimeModelPicker`（`pickers.tsx:30-82`）重叠；`LibraryPage` 仍存内存 `localFavorites`、重复 `assets-tag-input`、1000 条 `useAssetData`、`useSpatialAssets.ts:84` 空 `content_path` 及 `bots-teams-group.test.tsx` 基线回归；`apps/web/src/components/todo/`（23 文件）与 `components/tasks/`（23 文件）双树并存。

## What Changes

本变更覆盖 **Wave 15A（`W15A-1..2`）** 与 **Wave 15B（`W15B-1..6`）** 共 9 个有界子 PR：

- **Wave 15A（P0 收尾与 Go CLI/胶囊修复）**：
  - `W15A-1`：物理清除 `packages/bff-client/`（0 Git 跟踪文件）与 `apps/web/src/components/apparatus/`（5 文件 + 单测），清除 `HostManagementView.tsx:179` 过期注释；全面修正 `mobile-tabs.ts`（`4+1`：`['inbox', 'bots', 'agents', 'assets']` + `'nodes'`）、`ShellSidebar.tsx`、`Hotbar.tsx:77`、`GuidePage.tsx`、`PageHost.tsx`、`BotProfilePage.tsx`、PWA 清单与全站过期 `/workbench`、`/dispatch`、`/market`、`/media`、`/quests?tab=decide`、`/runs/:ref` 内部跳转。
  - `W15A-2`：修复 `desktop/capsule.go:107`（`sanitizeCapsuleRoute("") -> "/inbox"`）与 `desktop/capsule_test.go:254`；修复 `node/internal/herdr/attach_unix.go:153` 为 `herdr agent attach <target> [--takeover]`，以真实协议/参数契约测试替换 `node/internal/server/raw_stream_test.go:242` 假 Python 脚本，并固化禁用 `-race` 校验。
- **Wave 15B（P1 三泳道收敛）**：
  - `W15B-1`（Lane 1 · Herdr 解耦）：持久化 `FleetHerdrCoreClient`（`labelsByTerminal` / `parentByTerminal` / `templateByTerminal` 落盘 DB/FleetStore），切换 `main.ts:60` 至 `FleetHerdrCoreClient`，移除 `SocketHerdrCoreClient` 与 `startHerdrWorkspaceSync`（保留 `herdr-workspace.ts` 诊断/探测只读函数），迁移 `AcpHerdrMirror` 至 `FleetHub` 投影；对齐 `node/internal/herdr/herdr.go:507-524` `Resize` 与 `pty_mode="raw"`（`TIOCSWINSZ`）；将 `node/internal/server/server.go:101` 的 `gitx` 能力标为可选 `dev_host_git`。
  - `W15B-2`（Lane 2a · 跨包契约、Client 与 Mock 基座）：新增 `packages/contracts/src/asset-registry.ts [NEW]`（`lares.asset_registry.v1`）并扩展 `asset-uri.ts:92` `ASSET_REF_RE`（支持 `skl|mem|app|tpl|preset|cpk` + `@<version_id>`）及 `index.ts` 导出；在 `@pa/api-client` 新增 `TransportResult<T>`、`connectors-api.ts [NEW]`（消费 `packages/contracts/src/connectors-v2.ts` 规范 10 态 `CONNECTOR_HEALTH_STATES`）与 `runtime-config-api.ts [NEW]`；在 `@pa/api-mocks` 新增 `runtime-config-mock.ts [NEW]` 并切换 `index.ts:56` 默认场景为 `'agent_team_ops'`、统一 `isMockRequested()`；回归验证 `packages/dsh-plugin/`。
  - `W15B-3`（Lane 2b · 连接器与运行时配置前端迁移）：迁移 `ConnectorsPage.tsx`（消除 9 处裸 `fetch`）至 `ConnectorsTransport`；修正 `WorkbenchContext.tsx:267-268,1515-1536`、`plan-store.ts:232`、`SystemPage.tsx:169`、`proactive/store.ts:67`（统一 `isMockRequested()`、`'agent_team_ops'`、`TransportResult<T>`）；剥离 `EngineModelConfigPopover.tsx:94-161` 内联 `MOCK_*` 与 6 处裸 `fetch` 至 `runtime-config-api.ts [NEW]` + `runtime-config-mock.ts [NEW]`，并与 `RuntimeModelPicker`（`pickers.tsx:30-82`）合并为 `ComposerEngineCapsule` + `EngineAdvancedSettingsDialog`。
  - `W15B-4`（Lane 3a · `5+1` IA、三层输入器与 Library 收尾）：按 `ADR 0009` 收敛 `scenes.ts:47-58` 为 `5+1`（`automation` 并入 `agents`，`bots.also` 移出 `/fleet` 与 `/machines`），切换 `App.tsx:89,137` 等入口至 `/inbox`；迁移 `CenteredAgentBar.tsx:1106` 至 `<PromptComposer layoutVariant="floating" />` + `<ConfirmDialog>` + `runReconcile`（复用 `apps/web/src/components/composer/useComposerSession.ts`）；迁移 `ThreadChatView.tsx:535` 脱离 `packages/ui-kit/src/bots.tsx:431` 旧 `Composer`；完成 `LibraryPage` 收尾（`starred` 持久化、单一 `assets-tag-input`、退役 `useAssetData` 1000 条全量拉取、修复 `useSpatialAssets.ts:84`、E2E `?lens=gallery` 对齐与 `bots-teams-group.test.tsx` 修复）。
  - `W15B-5a`（Lane 3b1 · `todo/` → `tasks/` 阶段一）：在 `packages/client-core/src/todo-*.ts`（3 文件）抽象共享任务视图模型，将 `components/todo/`（23 模块，0 文件名重叠）内部实现并入 `apps/web/src/components/tasks/` 并更新 `components/tasks/` 内 15 个文件的 `../todo/` 相对导入（~41 路径 `<= 50`）。
  - `W15B-5b`（Lane 3b2 · `todo/` → `tasks/` 阶段二）：将全部 11 个外部源码调用方与 10 个单测文件（共 21 路径）迁移至 `apps/web/src/components/tasks/`。
  - `W15B-6`（Lane 3c · `todo/` → `tasks/` 阶段三）：物理删除 23 个 `apps/web/src/components/todo/` 跟踪文件并运行全仓验证。

## Dependencies

- 前置 OpenSpec 变更：`lares-product-closure-v1`（已合入 Wave 13–14 运行时自动发现与固定通知栏契约）。
- 架构与决策基线：`docs/architecture/lares-wave15-plus-production-plan.md`、`docs/adr/0009-ia-5-plus-1-convergence.md`、`docs/design/lares-r2-core-modules-redesign.md`、`docs/architecture/lares-herdr-dual-product-architecture.md`、`AGENTS.md`。
- 下游承接变更：`lares-control-plane-convergence-v1`（Wave 16 P2 依赖 `W15B-1` `FleetHerdrCoreClient` 持久化绑定、`W15B-2` 资产/连接器契约、`W15B-3` 传输层与 `W15B-4` `5+1` IA）。

## Scope

- **控制面服务端 (`server/`)**：`main.ts`、`core.ts`、`db/`、`runtime/{fleet-herdr-client.ts,herdr-core.ts,herdr-workspace.ts}`、`tests/`。
- **Go 节点与桌面端 (`node/`, `desktop/`)**：`node/internal/herdr/{attach_unix.go,herdr.go}`、`node/internal/server/{server.go,raw_stream_test.go}`、`desktop/{capsule.go,capsule_test.go}`。
- **共享包 (`packages/`)**：`packages/contracts/src/{asset-registry.ts [NEW],asset-uri.ts,index.ts,connectors-v2.ts}`、`packages/api-client/src/{connectors-api.ts [NEW],runtime-config-api.ts [NEW],errors.ts,index.ts}`、`packages/api-mocks/src/{runtime-config-mock.ts [NEW],index.ts}`、`packages/client-core/src/todo-*.ts`、`packages/ui-kit/src/bots.tsx`、`packages/dsh-plugin/`、`packages/bff-client/`（物理删除）。
- **Web 前端 (`apps/web/`)**：`app-shell/`、`auth/`、`components/{apparatus,bots,composer,composer-toolbar,market,office,plans,tasks,todo,RunReplayView.tsx,ThreadComposer.tsx}`、`context/`、`features/proactive/`、`lib/`、`pages/{agents,audit,bots,connectors,fleet,guide,library,plugin-pages,system}`、`public/`、`App.tsx`、`tests/`。

## Non-goals

- 不在本变更中拆分 `server/src/core.ts` 单体或合并 `TriggerDispatcher` / `ChannelGateway` / `AgentTeam`（留归 Wave 16 `lares-control-plane-convergence-v1`）。
- 不在本变更中实现非 Git `ExecutionLease` 泛化或 `HerdrReconcilePort` 重构（留归 Wave 16 `W16-1`）。
- 不在本变更中删除 `apps/web/src/features/proactive/components/`（24 文件，留归 Wave 16 `W16-2b`；`W15A-1` 仅修复其中 `OutcomeReportPanel.tsx:112` 的过期链接）。
- 不在本变更中实现多用户 Workspace RBAC、Standing-Grant、Pre-Flight 预算或 `/memory approval` 后端写闸门（留归 Wave 17 `lares-production-governance-v1`）。
- 不在本变更中裁剪 `App.tsx` 兼容重定向表至终态或外置 `dev-host`/垂直插件（留归 Wave 18 `lares-mobile-and-extensions-v1`）。
- 严格禁止引入 Monaco、CodeMirror、xterm（保持 `/fleet` 既有懒加载豁免不变）、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit，严禁运行 `go test -race`。

## Owner and boundary

- **Owner**：`agent/lares`（单仓统一控制面、`lares-node`、`desktop/`、`packages/*` 与 `apps/web`）。
- **子 PR 映射与 `LARES_WRITE_SCOPE` 写域拆分（均严格 `<= 50` 暂存路径/提交，遵循 `scripts/check-staged.mjs`）**：
  1. `W15A-1`（~31 路径）：Web P0 死文件清理（`packages/bff-client/` 占 0 Git 路径 + `components/apparatus/` 5 文件 + 单测）与全站过期路由修复。
  2. `W15A-2`（~6 路径）：`desktop/capsule.go` + `node/internal/herdr/attach_unix.go` + `raw_stream_test.go`。
  3. `W15B-1`（~18 路径）：`FleetHerdrCoreClient` 持久化、下线 `SocketHerdrCoreClient`/`HerdrWorkspaceSync`、`herdr.go` `Resize`、`server.go` `dev_host_git` 能力标记。
  4. `W15B-2`（~20 路径）：`@pa/contracts`（`asset-registry.ts [NEW]`、`asset-uri.ts`）+ `@pa/api-client`（`TransportResult<T>`、`connectors-api.ts [NEW]`、`runtime-config-api.ts [NEW]`）+ `@pa/api-mocks`（`runtime-config-mock.ts [NEW]`、`'agent_team_ops'`）+ `packages/dsh-plugin` 回归。
  5. `W15B-3`（~19 路径）：`ConnectorsPage`、`WorkbenchContext`、`plan-store`、`SystemPage`、`proactive/store` 与 `EngineModelConfigPopover` + `RuntimeModelPicker` 迁移。
  6. `W15B-4`（~27 路径）：`5+1` `scenes.ts` + `App.tsx` + `CenteredAgentBar` + `ThreadChatView` + `LibraryPage` 收尾 + E2E/单测。
  7. `W15B-5a`（~41 路径）：`packages/client-core/src/todo-*.ts`（3 文件）+ `components/todo/`（23 模块迁入 `components/tasks/`）+ 15 个 `components/tasks/*.tsx` `../todo/` 导入重写。
  8. `W15B-5b`（21 路径）：11 外部源码消费方 + 10 单测迁移至 `components/tasks/`。
  9. `W15B-6`（23 路径）：物理删除 `apps/web/src/components/todo/`（23 文件）。
- **兼容性边界**：
  - `server/src/runtime/herdr-workspace.ts` 仅移除 `startHerdrWorkspaceSync` 轮询耦合，保留 `diagnoseLocalHub`、`probeLocalHerdr`、`resolveHerdrWorkspaceSocket` 与 `HERDR_ALLOWED_KEYS`，确保 `onboarding/routes.ts:6` 与 `office-bridge.ts:2` 零破坏。
  - `apps/web/src/App.tsx` 在 `W15B-4` 保留历史路径重定向别名（并将默认落点切至 `/inbox`），外部书签零断裂，待 Wave 18 再按 `ADR 0009` 裁剪。
  - `packages/ui-kit/src/bots.tsx:431` 旧 `Composer` 在迁移 `ThreadChatView.tsx:535` 后保留 `@deprecated` 兼容导出直至 `mobile-390-audit.test.tsx` 等全量测试切至 `PromptComposer`。
  - `packages/dsh-plugin` 消费 `@pa/contracts` 的只读与 RPC 契约保持向后兼容，并在 `W15B-2` 执行专项测试门禁。
- **回滚策略**：
  - **Wave 15A**：纯代码/静态资源修正与死文件清理，无任何数据库 Schema 变更，任一子 PR 可通过 `git revert` 在单次提交内无损回滚。
  - **Wave 15B**：`W15B-1` 对 `FleetHerdrCoreClient` 采用新增持久化绑定表或 `fleet_docs`（`kind: 'herdr_binding'`）增量存储，不破坏现有 `assistant_runs` 主表结构，回滚时可切回绑定开关而不丢核心运行表；`W15B-2..6` 均保持旧重定向别名或 `@deprecated` 门面导出，且 `todo/` 仅在 `W15B-5a` 与 `W15B-5b` 全量验证通过后的独立 `W15B-6` 删除，支持按子 PR 精确回退。
