status: draft
owner: agent/lares
updated: 2026-12-03
openspec: —

# Lares 全仓冗余清理决策矩阵、通用 Agent 生产短板补齐与分期实施路线图（R3）

> **定位与范围**：本文档为 Lares（通用 Agent Team 与 Agent Bots 控制面）及执行节点生态的 R3 架构收口规划文档（`status: draft`，**仅含清理决策、短板设计与分期路线图，未改动业务源码**）。所有盘点结论均基于基线 `develop@d3cc933` 的静态源码与本机 `herdr 0.9.5` 实测核验，并严格遵守 `/Users/yeisme/workspace/lares/AGENTS.md`、`ADR 0001`（Workbench L1–L3 唯一真源）与 `ADR 0005`（Agent Team UX）既定不变量，以及本文提出的新 `5+1` 导航收敛决议（P1 经 OpenSpec / `ADR 0009` 固化）。

---

## 0. 执行摘要与核心判断

当前 `lares` 单仓（`develop@d3cc933`）同时叠加了多代产品演进遗留（Personal Assistant v1/v2、Social WorkOS v2/v3、Lares v4 漫剧/媒体/商业化以及 Wave 5–13 Bots/Teams/ACP/Connector-Center/Automation），导致控制面与前端呈现三大结构性病灶：

1. **多套并行实现未收口**：3 套 Connector/Channel 协议与服务栈、2 套 Inbox 与多处 Triage 分诊入口、3 处 Bot/Team 管理界面、2 套 Automation/Proactive 界面（其中 `apps/web/src/features/proactive/components/` 全目录 24 个文件——14 个顶层组件 + 10 个 `checkpoint-views/` 子视图——均未挂载任何路由）、3 套输入器/悬浮助手实现（`PromptComposer` / `ThreadComposer` / `CenteredAgentBar`，另有死组件 `GlobalBotDock`）、2 套任务树（`components/todo/` 23 文件 vs `components/tasks/` 23 文件）、多范式膨胀的 `library/` 资产页（74 文件）以及与 Web 割裂的移动端代码。
2. **通用 Agent Team / Bots 与软件研发强耦合**：`server/src/team-playbooks.ts`、`server/src/teams/from-playbook.ts`、`server/src/runtime/herdr-core.ts` 与 `server/src/run-kernel/receipt-gate.ts` 将 `herdr_template`、`pa-implementer`/`pa-reviewer`、Git `WorktreeLease`（`local_dir`）硬编码为默认编排前置条件；`server/src/main.ts:60` 仍直连 `SocketHerdrCoreClient` 绕过 `FleetHerdrCoreClient`，而 `node/internal/herdr/attach_unix.go:153` 与 `node/internal/herdr/herdr.go:507-524` 存在与本机 `herdr 0.9.5` 不兼容的 CLI/RPC 调用。
3. **生产级通用控制面能力缺失**：缺少多租户/Workspace RBAC 与常驻授权账本（Standing-Grant Ledger）、多引擎合并的持久化触发器、双向交互式渠道网关与可配置 DLP、受上下文隔离与 5s ACK/10s Heartbeat SLA 约束的 DAG 多 Bot 委派、非 Git `RunKernel` 持久化断点恢复、Pre-Flight 预算预扣与多 Provider 配额审计，以及统一资产与记忆写入审批闸门（`/memory approval`）。

---

## Part 1：全仓冗余、冲突与过度耦合清理决策矩阵（保留 / 合并 / 降级 / 下线）

### 1.1 导航与信息架构（IA）收敛决议（遵循 ADR 0001 / ADR 0005 并以 P1 ADR 0009 固化新 5+1 主导航）

先澄清架构真源边界：`docs/adr/0001-ia-single-source.md` 定义的是 **Workbench 三栏 L1–L3 合屏唯一真源**（`docs/design/workbench-ia.md`），并未定义 `5+1` 侧栏；早期 `5+1` 列表（`dispatch / bots / teams / quests / assets + system`）则源自 `docs/architecture/one-person-company-architecture.md:151-162`。而当前 `apps/web/src/app-shell/scenes.ts:47-58`（Wave 13）在主侧栏膨胀为 6 项（`inbox`、`bots`、`agents`、`automation`、`connectors`、`assets`）+ 底部 1 项（`system`）+ 隐藏 3 项（`teams`、`fleet`、`stats`）；同时 `apps/web/src/app-shell/mobile-tabs.ts:4` 仍引用已删除的 `'workbench'`，导致 `splitTabs()` 丢弃首项仅渲染 3 个主标签。

因此，本方案提出**新的 `5+1` IA 收敛决议**（须在 P1 通过 `openspec` 变更与新增 **`ADR 0009`** 正式取代 `one-person-company-architecture.md` 的旧版 5+1 列表并更新 `scenes.ts`），将主侧栏收敛为 **`inbox / bots / agents(含 automation) / connectors / assets + system`**，同时继续严格遵守 `ADR 0001`（Workbench L1–L3 语义真源）与 `ADR 0005`（按 `role` 分组、未知/陈旧只给对账、TUI 仅作抽屉逃生口）：

| 规范槽位（5+1 IA） | 规范路由 | 合并来源（现状 `scenes.ts` / 遗留路径） | 导航归属与 ADR 对齐说明 |
|---|---|---|---|
| **主 1：收件箱** | `/inbox` | `OmnichannelInbox`（`/inbox`）+ `BotsNav` `InboxView` + `NeedsYouStrip` + 原 `today/dispatch/workbench` 分诊 | 统一「董事会收件箱 + 全渠道聚合 + T3 分诊」；修复 `mobile-tabs.ts:4` 与 `ShellSidebar.tsx:159` 对 `/workbench` 的失效引用 |
| **主 2：Bots 与 Teams** | `/bots`（`also: ['/teams']`） | `BotsPage` + `Teams`（`/teams`）+ `BotsManagePage` + `TeamsManagePage` | 保持统一会话工作台与组织入口；Team 泳道严格遵循 `ADR 0005` 按 `AgentTeamMember.role` 分组（不按 Bot 拍平） |
| **主 3：调度与自动化** | `/agents`（`also: ['/automation']`） | `AgentsPage`（分发台 + `?mode=lanes`）+ `AutomationPage`（`/automation` 合并为 `/agents?view=automation` 子标签）+ `proactive/components/` | 将独立主导航 `automation` 收口至 `agents` 二级视图（保留 `/automation` 深链重定向与高亮），使主侧栏严守 5 项 |
| **主 4：连接器** | `/connectors` | `ConnectorsPage` + `SystemPage` 内 `ConnectorsPanel` / `ChannelsPanel` / `TelegramBridgePanel` | 统一全渠道与工具连接器中心（支持独立加载/报错/重授权态），消除 3 套并行连接器入口 |
| **主 5：资料与资产** | `/assets` | `LibraryPage`（Artifacts / Asset Hub / Transcripts / Memory）+ `SkillAssets` + `PromptApp` / `Blueprint` 视图 | 升级为通用 Agent 资产与记忆治理中心；剥离与研发无关的过度耦合工作区路径 |
| **底 +1：设置与统计** | `/system`（`also: ['/stats']`） | `SystemPage`（安全/BYOK/设备/MCP/插件）+ `AuditPage`（`/stats`） | 保留安全开关、设备锁、BYOK、MCP 客户端与审计统计 |
| **上下文切换模式** | `/fleet`（`rail: 'none'`） | `ShellSidebar.tsx:148-178` `ShellMode = 'lares' | 'herdr'` | 仅在开启 Herdr/节点托管模式时切入独立机群上下文栏；`XtermTerminalView` 仅作 `pty_available` 时的抽屉逃生口（`ADR 0005`） |

---

### 1.2 Web 前端清理决策矩阵（`apps/web/src/`）

| 模块 / 路径与关键符号 | 当前问题 / 状态 | 处置决策 | 目标态 / 去向 | 影响面（路由 / 契约 / 测试） | 迁移阶段 |
|---|---|---|---|---|---|
| `apps/web/src/App.tsx:90,112-136`（24 条旧路由重定向：`workbench`, `dispatch`, `market`, `media`, `runs/:ref`, `cockpit` 等） | 累积多代历史路径，部分页面/脚本仍直接跳转到重定向源路径 | **降级** | 保留兼容重定向至 P4 末期，但禁止内部组件主动链接；P1 清理内部引用后于 P4 统一标为废弃并缩短重定向表 | `App.tsx`、`BotProfilePage.tsx:90`、E2E 路由测试 | P0 / P4 |
| `apps/web/src/app-shell/scenes.ts:47-58` | 6 主项 + 1 脚项偏离收敛目标，且取代 `one-person-company-architecture.md:155-162` 旧版 5+1 列表 | **合并** | `automation` 归并入 `agents`（`also: ['/automation']`），主侧栏收敛为 `inbox / bots / agents / connectors / assets` + `system`，并通过 P1 OpenSpec / `ADR 0009` 固化新 5+1 决议 | `scenes.ts`、`ShellSidebar.tsx`、`lares-ia.spec.ts`、`openspec/`、`docs/adr/0009-*.md` | P1 |
| `apps/web/src/app-shell/mobile-tabs.ts:4,20`（`PRIMARY_TAB_KEYS`, `MOBILE_DOCK_LABELS`） | 引用已移除的 `'workbench'`，导致 `splitTabs()` 仅渲染 3 个主标签 | **合并** | 替换为 `['inbox', 'bots', 'agents', 'assets']`（第 5 格 `nodes`），恢复 4+1 移动端底栏 | `mobile-tabs.ts`、`HudBottomNav`、移动端 E2E | P0 |
| `apps/web/src/app-shell/ShellSidebar.tsx:159,184` | Herdr 切回 Lares 时 `navigate('/workbench')`；循环中仍判断 `s.key === 'workbench'` | **下线**（死分支） | 切换回 Lares 统一跳转 `/inbox`（或用户上次停留主路由），删除 `s.key === 'workbench'` 分支 | `ShellSidebar.tsx`、`WorkNav.tsx` | P0 |
| `apps/web/src/app-shell/AppShell.tsx:1075,1079`（`CenteredAgentBar`, `ProactiveSyncHost`, `MobileApprovalSheet`） | 挂载独立 `<textarea>` 版 `CenteredAgentBar` 与孤立移动端审批弹层 | **合并** | `CenteredAgentBar` 复用 `PromptComposer` 内核；`MobileApprovalSheet` 收敛至共享 `@pa/mobile` 审批卡片组件 | `AppShell.tsx`、全局快捷键与 E2E | P1 / P4 |
| `apps/web/src/pages/guide/GuidePage.tsx:48-93`（`SURFACES`） | 硬编码过期路由 `#/workbench`、`#/market`、`#/media` 与「工坊」旧截图 | **下线**（过期引用） | 全部更新为 `#/inbox`、`#/bots`、`#/agents`、`#/assets`，移除 `market`/`media` 入口说明并同步引导文案 | `GuidePage.tsx`、`public/guide/` | P0 |
| `apps/web/src/pages/plugin-pages/PageHost.tsx:71` & `BotProfilePage.tsx:90` | 仍硬编码跳转 `/dispatch` 与 `/runs/${r.ref}` | **下线**（过期引用） | 分别改为 `/inbox`（或 `/bots`）与 `/agents?run=${encodeURIComponent(r.ref)}` | `PageHost.tsx`、`BotProfilePage.tsx` | P0 |
| `apps/web/src/pages/bots/`（72 文件：`BotsPage`, `BotChat`, `BotManagement`, `BotsManagePage`, `TeamsManagePage`, `InboxView`, `HiringStudioPanel`, `OrgChartPanel`, `genome/GenomeWorkshop`, `group/`） | `BotManagement`、`/bots/manage`、`/teams/manage` 三处重复管理界面；`InboxView` 与 `/inbox` 割裂；`GenomeWorkshop`/`Hiring` 与严肃运营混合 | **合并** | 保留 `BotsPage`/`BotChat` 核心会话壳；`BotsManagePage` 与 `TeamsManagePage` 合并为统一管理抽屉/子页签，移除重复 `BotManagement` 嵌入视图；`InboxView` 只作 `/inbox` 过滤器投影；`GenomeWorkshop` 降级为 Bot 详情高级折页 | `pages/bots/`、`App.tsx`、Bot/Team E2E | P1 / P2 |
| `apps/web/src/pages/agents/`（20 文件：`AgentsPage`, `DispatchDesk`, `LaneCard`, `TeamBoard`, `RunDrawer`） | 与 `/automation` 分离；`DispatchDesk` 部分状态仍假设研发 Run | **保留**（并扩充承载 `automation`） | 保留任务分发、并发泳道与 `RunDrawer`；吸纳 `/automation` 作为子标签；泳道分组与对账严格遵守 `ADR 0005` | `pages/agents/`、`scenes.ts` | P1 / P2 |
| `apps/web/src/pages/fleet/`（37 文件：`FleetPage`, `HostManagementView`, `XtermTerminalView`, `GitDiffPane`, `RemoteFilesPane`, `PortForwardsPane`） | `GitDiffPane` 将研发 Git 视图混入主机管理；`HostManagementView.tsx:179` 仍注释引用死组件 `GlobalBotDock` | **保留**（主宿主能力）+ **降级**（研发 Git 视图） | 保留主机遥测、远程文件、端口转发与懒加载 `@xterm/xterm` PTY 逃生口（严守 `AGENTS.md` #2 例外及栅格逃生口）；`GitDiffPane` 降级为 Herdr/Dev-Host 可选模块；清理死注释 | `pages/fleet/`、`XtermTerminalView.tsx` | P1 / P4 |
| `apps/web/src/pages/connectors/ConnectorsPage.tsx:123-162` | 绕过 `@pa/api-client` 直接 `fetch`；初始化 9 条假 `defaultCatalogRecords()` 并 `.catch(() => undefined)` 静默吞错，**违反 Fail-Closed** | **合并**（并修复违约） | **P0** 先移除 `defaultCatalogRecords()` 与 `.catch(() => undefined)`（基于现有 `fetch` 渲染 Fail-Closed `<ErrorState>` 并更新单测）；**P1** 迁移至 `@pa/api-client`（`ConnectorsTransport`）+ `@pa/api-mocks/src/connectors-mock.ts`（`MockConnectorsTransport`）；**P2** 吸纳 `system/ConnectorsPanel`、`ChannelsPanel`、`TelegramBridgePanel` | `ConnectorsPage.tsx`、`@pa/api-client`、`@pa/api-mocks`、`apps/web/tests/` | P0 / P1 / P2 |
| `apps/web/src/pages/automation/`（4 文件）+ `apps/web/src/features/proactive/components/`（24 文件：14 个顶层组件含 `TriggersWorkbench`, `TriggerEditorDrawer`, `CheckpointPanel`, `FloatingInterventionHud`, `IntentContractCard`, `IntentRiskPanel`, `OutcomeReportPanel` 等 + 10 个 `checkpoint-views/` 子视图） | `AutomationPage` 用裸 `fetch` 与内置 mock；`proactive/components/` 全目录 24 文件仅在单测中被引用，从未挂载任何路由 | **合并 / 下线** | 下线并整体清理未挂载的 24 文件 `proactive/components/` 重复外壳；将 `OutcomeReport`/`Checkpoint`/`IntentContract` 领域卡片迁移并合入 `AutomationPage`（`/agents?view=automation`），统一走 `@pa/api-client` | `pages/automation/`、`features/proactive/`、单测迁移 | P1 / P2 |
| `apps/web/src/pages/library/`（74 文件：`AssetsBrowser`, `v2/`, `spatial/`, `photos/`, `preview-slots/`, `AssetHubPanel`, `TranscriptsPanel`, `MemoryVaultPanel`） | v1 与 v2 `data-testid` 碰撞（`assets-toggle-tree`/`assets-toggle-preview`）、`ViewPopover` 内联非浮层且排序不驱动 URL、`localFavorites` 内存态、`photos/` 仿 Apple Photos 过重、`MemoryVaultPanel` 与 `MemorySkillStudio` 割裂 | **合并** + **降级** | 修复 `AssetsBrowser` v1/v2 冲突与测试 ID；统一纳管 Artifacts/Memory/Skills/PromptApps/Blueprints；将 `photos/` 与重型 `spatial/`（无限画布/WebWorker 瀑布流）**降级**为可选多媒体画廊视图（默认轻量清单/树+预览） | `pages/library/`、`MemorySkillStudio.tsx`、`packages/client-core/src/asset-*` | P1 / P3 |
| `apps/web/src/pages/audit/`（18 文件，含 `OfficeScene.tsx`） | 统计审计与 2.5D/WebGL 游戏化办公室场景 `OfficeScene.tsx` 混置 | **保留**（统计/审计）+ **降级**（`OfficeScene.tsx`） | 保留 `UsageTab`、`AuditLog`、`VitalsTab`、`RoutesTab`、`DecideCards` 并归属 `/system?section=stats`；将 `OfficeScene.tsx`（含 `@types/three` 依赖）降级为可选外观开关，默认不加载 | `pages/audit/`、`AuditPage.tsx` | P1 / P4 |
| `apps/web/src/pages/system/`（22 文件：`ConnectorsPanel`, `ConnectorLinks`, `ChannelsPanel`, `TelegramBridgePanel`, `SkillAssets`, `ToolingPanels`, `StewardPanel`, `ByokConfigPanel`, `SystemPanels`） | 包含 3 套重复的连接器/渠道设置面板与 2 处重复技能管理面板 | **合并** | 保留安全开关、设备配对、BYOK、MCP 客户端、运行时、导入与偏好设置；`ConnectorsPanel`/`ChannelsPanel`/`TelegramBridgePanel` 统一重定向或内嵌复用 `/connectors`；`SkillAssets` 资产管理收归 `/assets` | `pages/system/`、`ConnectorsPage.tsx`、`LibraryPage.tsx` | P2 |
| `apps/web/src/pages/plugin-pages/` & `apps/web/src/pages/auth/` | `PageHost`、沙箱 iframe 与 `AigoraOAuthCallbackPage` 属核心扩展与认证回调 | **保留** | 保留并修复 `PageHost.tsx:71` 返回 `/dispatch` 的过期路径；维持 `check-iframe-sandbox.mjs` 沙箱门禁 | `pages/plugin-pages/`、`pages/auth/` | P0 |
| `apps/web/src/components/ThreadComposer.tsx` (1526行) vs `CenteredAgentBar.tsx` (1135行) vs `GlobalBotDock.tsx` vs `packages/ui-kit/src/composer/PromptComposer.tsx` vs `packages/ui-kit/src/bots.tsx:431` `Composer` | `ThreadComposer.dense` 零调用方；`ComposerToolbar` 未渲染 `picker` 致 `/attach` 失效；`EngineModelConfigPopover`（`:314-525` 在 `!isMock` 下已 Fail-Closed，并将 `MOCK_*` 门控在 `if (isMock)` 内）仍存在裸 `fetch`+内联 `MOCK_*` 主包残留并与 `RuntimeModelPicker` 竞争；`CenteredAgentBar` 自建 `<textarea>` 缺失附件/确认弹窗/对账；`GlobalBotDock` 死组件；`ThreadChatView` 用旧 `Composer` | **合并** + **下线**（死组件/内联 mock） | 1. **P0** 下线死组件 `GlobalBotDock.tsx`（及对应死测试）；<br>2. **P1** 将 `EngineModelConfigPopover.tsx` 内联 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY` 与 `/v1/runtimes/*`、`/v1/kernel/jev-policy` 裸 `fetch` 统一迁入 `@pa/api-client`（`runtime-config-api.ts`）+ `packages/api-mocks/src/runtime-config-mock.ts`（`MockRuntimeConfigTransport`），同步下线旧 `ui-kit/src/bots.tsx` `Composer`，并以 `PromptComposer` + `useComposerSession` 为唯一引擎，修复 `ComposerToolbar.picker` 渲染、合并两个模型选择器、`CenteredAgentBar` 作为轻量全局壳复用内核（避免 P0 引发 `w11`/`w12` `?mode=mock` 回归） | `components/ThreadComposer.tsx`、`composer-toolbar/`、`CenteredAgentBar.tsx`、`GlobalBotDock.tsx`、`ThreadChatView.tsx`、`apps/web/tests/` | P0 / P1 |
| `apps/web/src/components/todo/`（23 文件）vs `apps/web/src/components/tasks/`（23 文件） | 两套 23 文件的任务 UI 树并行维护（`AppShell` 用 `todo/`，`BotTasksTab` 用 `tasks/`） | **合并** | 抽象统一 `@pa/client-core` 任务视图模型，合并为单一 `components/tasks/` 套件（`QuickBoard`/`TaskEditorHost` 与 `BotTasksTab` 共用视图原语） | `components/todo/`、`components/tasks/`、`AppShell.tsx`、`BotTasksTab.tsx` | P1 |
| `apps/web/src/components/apparatus/`（5 文件） | 遗留蒸汽朋克 SVG 装置组件，零页面挂载 | **下线** | 完整删除 `components/apparatus/` 及其遗留测试引用 | `apps/web/src/components/apparatus/` | P0 |
| `apps/web/src/components/market/`（`MarketSummonDrawer`, `TryoutDrawer`, `PackOfferDialog`）& `components/media/`（`AigoraMediaStudio`） | 垂直媒体工坊与早期市场抽屉散落于通用组件树 | **降级** | `MarketSummonDrawer`/`PackOfferDialog` 收敛为通用 Bot/Team 模板与资产包安装器；`AigoraMediaStudio` 降级为可选插件/扩展页，不侵入核心链路 | `components/market/`、`components/media/`、`LibraryPage` | P4 |
| `apps/web/src/components/inbox/OmnichannelInbox.tsx` & `apps/web/src/components/office/NeedsYouStrip.tsx` | 承接全渠道消息与待办高亮 | **合并** | 统一为 `/inbox` 唯一主视图（含 Triage 队列 + Approval/Reconcile 置顶区），`NeedsYouStrip` 保留为全局轻提示条并深链至 `/inbox` | `components/inbox/`、`components/office/` | P2 |

---

### 1.3 Mobile 与 Shared Packages 清理决策矩阵

| 模块 / 路径与关键符号 | 当前问题 / 状态 | 处置决策 | 目标态 / 去向 | 影响面（路由 / 契约 / 测试） | 迁移阶段 |
|---|---|---|---|---|---|
| `apps/mobile/`（`@pa/mobile`：`MobileCompanionApp`, `e2ee-pairing`, `SocialWorkOsMobile`, `FleetMobile`） | 仅纯 props 测试库，与 `apps/web` 无运行时连接；内含 `SocialWorkOsMobile` 早期社交模型 | **合并**（核心）+ **降级**（Social 卡片） | 保留 `e2ee-pairing`、`MobileCompanionApp` 审批/对账/只读 `FleetMobile`；将 `SocialWorkOsMobile` 改造为通用 Team 晨报/裁决卡片 | `apps/mobile/`、`apps/web/src/components/mobile/` | P4 |
| `apps/mobile-native/`（`@pa/mobile-native`：`capacitor.config.ts`, `native-bridge.ts`） | 仅 Mock 测试，尚未同步原生工程目录，未连接 Web/Mobile 统一入口 | **保留**（并落地壳连接） | 作为复用 `apps/web/dist` 的零重写原生壳（Push/生物识别解锁 HTTP 423/`since_seq` 恢复），P4 与 `@pa/mobile` 视图对齐 | `apps/mobile-native/`、`apps/web` | P4 |
| `apps/web/src/components/mobile/`（`MobileApprovalSheet`, `MobileHostBanner`, `useOfflineOutbox`） | 与 `@pa/mobile` `ApprovalSheet` 重复实现移动审批与离线队列 | **合并** | 将通用审批逻辑与离线 outbox 抽取至 `@pa/client-core` / `@pa/mobile`，`AppShell` 在窄屏直接复用统一组件 | `apps/web/src/components/mobile/`、`apps/mobile/` | P4 |
| `packages/bff-client/dist/` + `tsconfig.tsbuildinfo` | 无 `package.json` 与 `src/`，系更名为 `@pa/api-client` 后的磁盘编译残留 | **下线**（物理清除） | P0 直接移除 `packages/bff-client/` 目录并确认 `.gitignore` 规则 | 磁盘/工作区构建卫生 | P0 |
| `packages/contracts/`（`connectors-inbox.ts`, `runtime-todo.ts`, `channels.ts`, `asset-library.ts`, `social-v3.ts`, `lares-v4.ts`, `proactive/*`） | 3 套互不兼容的连接器/渠道状态枚举；`asset-library` 缺少生命周期/ACL/版本；存在漫剧专用错误码 `character_anchor_unfrozen` | **保留**（主干）+ **合并**（连接器/资产契约）+ **降级**（垂直领域） | 1. 新增统一 `packages/contracts/src/connectors-v2.ts`（`lares.connector.v2`）映射/收敛 A/B/C 状态与结构化错误码；<br>2. 扩展通用资产治理契约 `asset-registry.ts`（`lifecycle`/`acl`/`version`/`ASSET_REF_RE` 含 `cpk_`）；<br>3. 按 `yeisme-evolutionary-change-policy` 渐进废弃 `character_anchor_unfrozen` 等垂直常量 | `packages/contracts/`、前后端类型检查 | P1–P3 |
| `packages/client-core/`（`WorkbenchState`, `applyAssistantEvent`, `evaluateApprovalGuard`, `asset-*`, `todo-*`, `social-workos.ts`） | `asset-*` 存在 6 个重叠模块；`todo-*` 与前端 `tasks/` 模型存在局部重叠 | **保留**（主干）+ **合并** | 保留事件机、审批守卫、对账判定核心；合并 `asset-library`/`asset-boards`/`asset-piles`/`asset-spatial` 的重叠状态切片 | `packages/client-core/` | P1 / P3 |
| `packages/api-client/`（`createLaresApiClient`, `PersonalAssistantTransport` + 25+ 领域模块） | 部分前端页面（`ConnectorsPage`、`AutomationPage`、`MemorySkillStudio`、`EngineModelConfigPopover`）绕过本包直接裸 `fetch` | **保留**（并收口全量 API 调用） | 在 P1 补齐 `ConnectorsTransport` 与 `runtime-config-api.ts`（`/v1/runtimes/*`、`/v1/kernel/jev-policy`），并在 P1/P2 补齐 Automation / Memory 强类型 Transport 方法；禁止页面层裸 `fetch` | `packages/api-client/`、全量前端页面 | P1–P2 |
| `packages/api-mocks/`（`isMockModeEnabled`, `loadDevMocks`, `MockPersonalAssistantTransport`, `AcpTeamShowcaseMock`, `tooling-presets-mock.ts`, `channels-mock.ts`） | 缺失连接器 `429`/超时/过期/降级/对账/空态预设；默认 mock 场景 `acp_team_showcase` 强绑定编码任务；`ConnectorsPage` 无 mock 实现 | **保留**（主干）+ **降级**（`AcpTeamShowcaseMock` 非默认） | 在 P1 补全 `packages/api-mocks/src/connectors-mock.ts`（`MockConnectorsTransport`，9+1 态连接器预设矩阵）与 `runtime-config-mock.ts`；将默认 `?mode=mock` 场景 ID 统一指定为 **`'agent_team_ops'`**（替换 `packages/api-mocks/src/index.ts:56` 的 `'acp_team_showcase'` 并统一 `WorkbenchContext.tsx:268` 的 `'normal'`），`acp_team_showcase` 降为可选研发场景预设 | `packages/api-mocks/`、E2E mock 测试 | P1 / P4 |
| `packages/ui-kit/` & `packages/tokens/` | `ui-kit/src/bots.tsx:431` 存在旧 `Composer`；`tokens/colors.ts` 为唯一允许 hex 白名单 | **保留**（主干）+ **下线**（旧 `Composer`） | 保留设计原语、`PromptComposer`、`Select`/`RichSelect` 与 `tokens/colors.ts`；下线旧 `Composer` 并迁移 `ThreadChatView` | `packages/ui-kit/`、`packages/tokens/` | P1 |
| `packages/dsh-plugin/`（`@yeisme/dsh-personal-assistant`） | DSH 外部宿主桥接插件 | **保留** | 保持只读契约消费与 RPC 桥接，不引入业务分支 | `packages/dsh-plugin/` | P1 |

---

### 1.4 服务端控制面清理决策矩阵（`server/src/` 与 DB Schema）

| 模块 / 路径与关键符号 | 当前问题 / 状态 | 处置决策 | 目标态 / 去向 | 影响面（路由 / DB / 契约 / 测试） | 迁移阶段 |
|---|---|---|---|---|---|
| `server/src/core.ts`（7,837 行 `ControlPlane`） | 单体巨石文件承载 Goal/Run/Bot/Team/Todo/Triage/Approval/Event/Subagent 全部核心逻辑 | **保留**（模块化拆分） | 保留核心状态机语义，按领域拆分为 `goals/`、`runs/`、`subagents/`、`approvals/`、`triage/` 组合模块，`core.ts` 退化为门面聚合 | `server/src/core.ts`、`server/tests/` | P2 |
| `server/src/main.ts:60,175-187`（`createDefaultHerdrCoreClient` -> `SocketHerdrCoreClient`, `startHerdrWorkspaceSync`, `AcpHerdrMirror`）vs `runtime/fleet-herdr-client.ts` | 服务端直连 `~/.config/herdr/herdr.sock`，与 `lares-node` 抢占/重复建连；`FleetHerdrCoreClient` 完全未接入且状态仅存内存 `Map` | **下线**（服务端直连 socket）+ **合并**（`FleetHerdrCoreClient` 转正） | 移除 `SocketHerdrCoreClient` 与 `HerdrWorkspaceSync` 直连，全部通过 `FleetHub -> lares-node`（`lares.node.v1`）观测与派发；将 `FleetHerdrCoreClient` 映射元数据持久化入库 | `server/src/main.ts`、`runtime/herdr-core.ts`、`runtime/fleet-herdr-client.ts` | P1 |
| `server/src/team-playbooks.ts` & `server/src/teams/from-playbook.ts` & `server/src/runtime/herdr-core.ts:125-181`（`TEAM_PLAYBOOKS`, `DEFAULT_HERDR_TEMPLATES`） | 强迫每个 `TeamPlaybookStage` 绑定 `herdr_template` 与 `worktree_mode`；`from-playbook.ts` 将所有角色映射到 4 个软件研发席位（`lead/researcher/implementer/reviewer`） | **降级**（研发剧本外置）+ **保留**（通用剧本模型） | 去除强制 `herdr_template`/`worktree_mode` 字段，改为可选 `runtime_binding` + `workspace_isolation`；将 `research-implement-review` / `bug-hunt-verify` / `pa-implementer` 移入可选 Dev-Host 扩展包；默认提供通用调研/运营/审批/客服编队模板 | `team-playbooks.ts`、`teams/from-playbook.ts`、`runtime/herdr-core.ts`、MCP `pa://agent-teams/playbooks` | P1 / P2 |
| `server/src/run-kernel/receipt-gate.ts:56-78`（`ReceiptGate`, `BunAcceptanceRunner`）& `herdr-reconcile.ts` | `verify()` 强制检查 Git `WorktreeLease`（`local_dir`）否则直接 `reconcile_required`；`HerdrReconcilePort` 依赖不存在的 `hc` 终端标签 | **保留**（内核）+ **合并**（泛化改造） | `ReceiptGate` 抽象为 `ExecutionLease` + `VerificationStrategy`（支持非 Git 结构化输出/工具回执/人工确认/可选 worktree 命令）；`HerdrReconcilePort` 改查 `FleetHub`/`RunCheckpointStore`/`Outbox` 实证 | `server/src/run-kernel/`、kernel DB 测试 | P1 / P2 |
| 3 套团队编排模型：`teams/` vs `social/`（18 张 `docTable`）vs `scenarios/` + `lares_crew_sessions` | `teams/` 管执行与深度，`social/` 管 `OrgSpace`/`BotGenome`/`GroupOrchestrator` 群聊仪式，`scenarios/` 管漫剧编队，三者身份与会话割裂 | **合并**（`teams/` + `social/` 核心群聊）+ **降级**（`scenarios/`） | 以 `teams/` + `GroupThread` + `BotProfile` 收敛为唯一 `AgentTeam` 脊柱；保留 `social/` 中有价值的 `/standup`/`/handoff`/`/debate` 协同协议与 `OrgSpace`；`scenarios/` 降级为可选插件模板 | `teams/`、`social/`、`scenarios/`、`db/schema.ts`、`social/schema.ts` | P2 / P4 |
| 4 套调度与触发循环：`runtime/scheduler.ts` vs `routines/` vs `events/` vs `proactive/` | `scheduler.ts` 仅驱动 `routines/`，未驱动 `proactive/trigger-scheduler.ts`；`routines` 仅支持 `bot_ref` 与 5 个白名单事件；`events/` 另有一套 `EventTriggerRouter` + `DeadLetterQueue` | **合并** | 收敛为单一 `TriggerDispatcher` 引擎：统一承载 Cron（IANA/DST）、Webhook、事件订阅、Proactive 触发规则、Zero-LLM 脚本模式与持久化 DLQ | `runtime/scheduler.ts`、`routines/`、`events/`、`proactive/` | P2 |
| 3 套连接器与渠道栈：`connectors.ts` vs `connectors-office/` vs `channels/`（含 `telegram.ts`） | `http/server.ts:1374-1388` 将 `ConnectorRecord` 与 `ConnectorItem` 混拼在 `/v1/connectors`；`connectors-office/index.ts:85-89` 将企微/钉钉/Slack/Webhook 硬编码为 `not_configured`；`channels/service.ts:5` 锁死外发仅计数摘要 | **合并** | 统一收敛为 `ChannelGateway` + `ConnectorRegistry`，废除混合响应拼装；以可配置 DLP 策略替代写死计数锁；将 `connectors-office/` 适配器并入统一驱动插件规范 | `connectors.ts`、`connectors-office/`、`channels/`、`http/server.ts:1374-1388` | P2 |
| 3 套 Checkpoint 机制：`runtime/worktree.ts` (`refs/pa/checkpoints/...`) vs `run-kernel/checkpoint.ts` (`RunCheckpointStore`) vs `proactive/workflow-engine.ts` (`openCheckpoint`) | `RunCheckpointStore` 已落表 `assistant_state` 却未接入 `ControlPlane` 通用 Run 恢复；与 Git 隐式引用、Proactive 审批检查点各自为政 | **保留**（`RunCheckpointStore` 升为主干）+ **降级**（Git hidden-ref）+ **合并**（审批断点） | `RunCheckpointStore` 接入 `ControlPlane` 成为非 Git 通用 Run 的唯一状态恢复/分叉基础设施；Proactive `openCheckpoint` 转为 `ApprovalGate` 暂停节点；Git `refs/pa/checkpoints/` 降级为 Herdr/Dev-Host 工作树扩展 | `run-kernel/checkpoint.ts`、`runtime/worktree.ts`、`proactive/workflow-engine.ts` | P2 |
| `server/src/runtime/worktree.ts` & `assistant_worktree_leases` 表 | 默认 `repo_name: 'personal-assistant'`、`base_branch: 'develop'`，把 Git 工作树租约放在核心 DB 表前缀 | **降级** | 迁移定位为 **Herdr / Dev-Host 扩展租约适配器**（由 `ExecutionLease` 统一索引），不再作为新建通用 Bot/Team 的默认字段 | `runtime/worktree.ts`、`db/schema.ts:81-105` | P1 / P4 |
| `server/src/commerce/`（5 张 `lares_*` 表：`lares_commerce_entitlements`, `lares_crew_sessions`, `lares_hosted_sites`, `lares_media_jobs`, `lares_proactive_drafts`）、`server/src/media/`、`server/src/scenarios/` | 强耦合早期漫剧/商业化托管网站逻辑与 CLI `pa crew`/`pa media`/`pa commerce` | **降级**（插件化外置）或 **下线**（非通用托管表） | P2 先通过能力位开关默认关闭并隔离路由；P4 将 `media/`、`commerce/`、`scenarios/` 剥离为可选扩展包（保留只读迁移兼容期后归档旧 CLI 命令） | `commerce/`、`media/`、`scenarios/`、`cli.ts`、`mcp.ts` | P4 |
| `server/src/auth/`（`auth_owners`, `auth_devices`, `auth_pairing_codes`）& `http/auth.ts:119` | 单 Owner 模式，proxy 模式非 `PA_OWNER_REF` 直接抛 404 | **保留**（设备配对底座）+ **升级**（RBAC 扩展） | 保留现有设备配对与 session 令牌机制，向下兼容单人桌面版默认 `owner`，扩展 `workspaces` / `workspace_members` / RBAC 角色 | `auth/`、`http/auth.ts`、`db` 迁移 | P3 |
| `server/src/memory/`、`assets-hub/`、`skills/`、`prompts/`、`office/`（`MemoryVaultPanel` 后端） | 记忆分属 `/v1/office/memories` 与 `/v1/memory/entries` 两套；技能分属 `/v1/skills/assets` 与 `/v1/memory/skills`；缺少写入审批与版本 | **合并** | 统一为单一 `AssetAndMemoryService`（`/v1/assets/*` + `/v1/memory/*` 兼容别名），增加 `/memory approval` 提议队列、Team/Bot ACL 与不可变版本表 | `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts` | P3 |

---

### 1.5 Node、Desktop、Scripts 与 Skills 清理决策矩阵

| 模块 / 路径与关键符号 | 当前问题 / 状态 | 处置决策 | 目标态 / 去向 | 影响面（节点 / 桌面 / 门禁） | 迁移阶段 |
|---|---|---|---|---|---|
| `node/cmd/lares-node/main.go` & `node/internal/{server,proto,executor,fsx,ports,tunnel,sysinfo,sessionlog,enrich}` | 零监听端口 stdio NDJSON 运行时，是 Lares 跨机安全执行基石 | **保留** | 严守 `CGO_ENABLED=0` 与零监听端口；`tunnel` 默认回环地址限制不变 | `node/`、`server/src/fleet/` | P0–P4 |
| `node/internal/herdr/attach_unix.go:153`（`exec.Command(..., "attach", "--pane", paneID)`） | `herdr 0.9.5` 不存在顶层 `herdr attach` 子命令（实为 `herdr agent attach <TARGET>`），原测试仅用假 Python 脚本遮掩 | **合并 / 修复** | 修正为 `herdr agent attach <target>`（支持 `--takeover`），并补充基于真实协议契约（禁用 `-race`）的回归测试 | `node/internal/herdr/attach_unix.go`、`node/internal/server/raw_stream_test.go:242` | P0 |
| `node/internal/herdr/herdr.go:507-524`（`Resize` 发送 `cols`/`rows`） | `herdr 0.9.5` `pane.resize` 仅接受 `--direction` + `--amount`，`cols`/`rows` 必触发 `CodeUnsupported` | **降级**（明确协议回退契约） | 移除无效 `cols`/`rows` RPC 猜测：需精确视口尺寸时显式走 `native` PTY (`pty_mode=raw`)，Herdr pane 仅映射相对缩放或只读镜像 | `node/internal/herdr/herdr.go`、`executor/stream.go` | P1 |
| `node/internal/gitx/`（`git.{status,bundle,apply,diff}`）& `node/internal/quota/`（仅解析 `.codex/sessions`） | `gitx` 属研发主机原语；`quota` 仅支持单一供应商本地日志 | **降级**（`gitx` 标为 dev-host 能力）+ **升级**（`quota` 多厂商） | `gitx` 在节点能力声明中标为 `capability: 'dev_host_git'` 按需启用；`quota.read` 扩展支持 Claude / Pi / Gemini / Codex 多厂商本地会话与速率头 | `node/internal/gitx/`、`node/internal/quota/` | P1 / P3 |
| `desktop/`（`main.go`, `daemon.go`, `localbridge.go`, `port_bridge.go`, `capsule.go`, `tray_hotkey.go`） | `desktop/capsule.go:107` `sanitizeCapsuleRoute` 空路径默认返回 `/dispatch`（旧路由）；`desktop/build/` 与 `renderer/assets/` 易留本地未清理构建产物 | **保留**（并修复默认路由） | 将 `capsule.go:107` 默认路由改为 `/inbox`（或 `/bots`）；保持 `CGO_ENABLED=0`、敏感路径拦截、锁屏解绑与零直连 Herdr；强化构建脚手架清理规范 | `desktop/capsule.go`、`desktop/build.mjs` | P0 |
| `/Users/yeisme/.agents/skills/herdr-worktree-parallel-delivery/SKILL.md:52` | 第 52 行通用示例含 `go test -race -count=1 ./...`，若在 `lares` 仓执行直接违反 `AGENTS.md` #1 | **降级 / 警示注释** | 该 Skill 属用户全局外部 Skill（非本次修改范围），在 Lares 仓库内执行工作流时显式覆盖规则：**严禁运行 `-race`**，所有 Go 测试必须使用 `CGO_ENABLED=0 go test -count=1 ./...` | `.agents/skills/` 协同规范与 CI 门禁 | P0 |
| `.agents/skills/`（20 个仓内 Skill）& `openspec/specs/`（114 个）& `docs/`（77 个） | `personal-assistant-team-operator/SKILL.md` 等研发流水线 Skill 与通用 Agent 运营规则交织；`openspec/` 含历史 `personal-assistant-*` 与 `lares-*` 双命名 | **保留**（工具/契约 Skill）+ **降级**（研发流水线 Skill 标明适用范围） | 保持研发元 Skill 仅作「仓库开发期工程约束」而非运行时产品模型；P2 起所有架构变更走 `openspec/changes/lares-*` 并同步 `docs/README.md` 与 `node scripts/check-docs.mjs` | `.agents/skills/`、`openspec/`、`docs/` | P0–P4 |

---

## Part 2：通用 Agent Team 与 Agent Bots 生产级短板分析与目标设计

结合对标产品（OpenClaw、Cindy、Hermes、Orca、T3、Claude Desktop、Linear、Raycast）的最佳实践与 `lares` 仓内现实短板，下面给出 8 个生产级核心能力的完整目标设计。

### 2.1 短板 1：多用户 Workspace、RBAC 与 Standing-Grant 常驻授权账本

- **现状缺陷**：`server/src/http/auth.ts:119` 在 `proxy` 模式下对任何非 `PA_OWNER_REF` 请求返回 `404`，`auth_owners`/`auth_devices` 仅支持单人所有权，缺乏组织/团队成员隔离、Bot/Connector 细粒度 ACL 以及类似 OpenClaw/Hermes 的可审计常驻授权账本。
- **目标架构设计**：
  1. **多租户与 RBAC 模型**：引入 `workspaces`、`workspace_members`（角色枚举 `owner | admin | operator | viewer`）、`actor_identities`（区分人类用户 `human` 与受控代理 `bot_actor`，对标 Linear `actor` OAuth 模式）及资源级授权表 `resource_acls`（覆盖 `bot_ref`、`team_ref`、`connector_ref`、`asset_ref`）。向后兼容单人桌面模式：首次启动自动生成默认个人 Workspace 并将本地配对设备绑定为 `owner`。
  2. **Standing-Grant Approval Ledger（常驻授权账本，对标 OpenClaw Exec Approvals + Hermes `top_level_only`）**：
     - 数据模型 `assistant_approval_grants`：`grant_ref`、`workspace_ref`、`subject_kind`（`bot | team`）、`subject_ref`、`capability_scope`（`command | tool | connector_egress | memory_write`）、`pattern`（精确命令/MCP 工具/域白名单）、`security_mode`（`deny | allowlist | full`）、`ask_mode`（`off | on_miss | always`）、`max_uses`、`used_count`、`expires_at`、`revoked_at`、`granted_by_user_ref`。
     - **`top_level_only` 权限隔离铁律**：子 Agent（`depth >= 1`）触发高危动作时，批准请求必须**向上冒泡**至根会话/人类审批队列；严禁任何子 Agent 调用或批量动作修改 `assistant_approval_grants` 写入永久 `"Always"` 规则，彻底杜绝权限提升漏洞。
     - **UI 与审计**：在 `/system` 安全中心与 `/inbox` 提供每行独立的「剩余次数 / 过期时间 / 一键吊销（Revoke）」台账，并在 `deviceLocked === true` 时对全部活跃常驻授权强制降级为 `ask_mode: 'always'`（Fail-Closed）。

### 2.2 短板 2：统一持久化触发器 / Cron / Webhook / Event 分发器

- **现状缺陷**：`runtime/scheduler.ts`、`routines/`、`events/`、`proactive/` 四套循环割裂，其中 `proactive/trigger-scheduler.ts` 未接入主调度器，`routines` 仅限 `bot_ref` 与 5 类事件白名单。
- **目标架构设计**：
  1. **单一持久化调度引擎 `TriggerDispatcher`**：合并 4 套循环为唯一入口，支持 4 类触发源（`cron` 5 字段 IANA/DST、`once`、`webhook` HMAC 验签、`domain_event`）与 4 类执行目标（`bot_ref`、`team_ref`、`workflow_ref`、`script_check`）。
  2. **Zero-LLM `"no_agent"` 确定性脚本模式（对标 Hermes `cronjob_manage`）**：例行健康巡检（磁盘/端口/额度探测、Webhook 数据校验）默认以无模型消费的确定性探针/规则执行；仅当规则命中阈值或异常断言时才派生 LLM `Bot` / `Team` Run，将日常巡检 Token 成本降至零。
  3. **可靠性语义**：引入固定时间桶幂等键 `idempotency_key = "${trigger_ref}:${bucket_iso}"`、免打扰时段（Quiet Hours，紧急审批可配置旁路）、指数退避重试，以及持久化死信队列 `dead_letter_entries`（在 `/agents?view=automation` 提供因果链 Trace、Dry-Run 模拟与单条/批量重放）。

### 2.3 短板 3：统一双向 `ChannelGateway` 与 `ConnectorCenter`

- **现状缺陷**：`connectors.ts`、`connectors-office/`、`channels/`（及 `telegram.ts`）三套并存；`http/server.ts:1374-1388` 混拼不兼容结构；`connectors-office/index.ts:85-89` 将企微/钉钉/Slack/Webhook 硬编码为 `not_configured`；`channels/service.ts:5` 写死外部通道仅发计数摘要，无法承载双向审批与问答。
- **目标架构设计**：
  1. **单一契约与独立状态机**：统一 `packages/contracts/src/connectors-v2.ts`（`lares.connector.v2`，合并 `connectors-inbox`、`runtime-todo`、`channels` 状态语义），支持 10 个规范 `ConnectorHealthState` 与结构化错误码：`ready`、`unauthenticated`（`unauthorized`）、`auth_expired`（`token_expired`）、`config_missing`、`rate_limited`（含 `retry_after_ms`）、`degraded_partial`、`timeout_unreachable`、`reconcile_required`、`disabled`、`empty`。每个连接器/绑定维护独立加载与诊断态（对标 OpenClaw Control UI 与 Raycast MCP 诊断面板），单个连接器失败不阻塞面板其余条目。
  2. **双向会话路由（Bindings）与交互式卡片审批**：建立 `channel_bindings`（`(channel_kind, external_account_id, external_thread_id) -> (workspace_ref, target_kind: bot|team, target_ref)`），支持 Feishu/Telegram/Slack/Discord/WeCom/DingTalk 的双向消息流与交互式审批卡片（携带一次性签名回调 nonce + 防重放窗口 + 审批人身份核验）。支持 Claude `.mcpb` 式零手写 JSON 配置引导与 Raycast 式交互参数补全表单（Elicitation）。
  3. **可配置 DLP 策略替代写死计数锁**：将 `channels/service.ts` 硬件锁升级为分通道可配置 DLP 策略（`dlp_mode: 'count_only' | 'redacted_summary' | 'scoped_full'`，默认外部群聊仍为 `count_only` / `redacted_summary`），内置密钥/Token/PII 正则脱敏与 `.ssh`/`.env`/`*.pem`/`*.key` 路径阻断，且在 `deviceLocked` 时强制退回 `count_only` 并写入跳过审计。
  4. **统一凭据与健康探针**：OAuth Token 自动刷新与加密存储（桌面端依托密钥链/受控本地加密库，服务端支持 KMS/加密列），集成 429 熔断器与 SSRF 固定解析出站代理（保留 `channels/egress.ts`）。

### 2.4 短板 4：多 Bot DAG 委派、上下文隔离交接与 Linear 式 SLA

- **现状缺陷**：`core.ts` 子代理委派被锁死在 `MAX_SUBAGENT_DEPTH = 2` 与固定 `RunRole`；`social/orchestrator.ts` 另跑一套群聊回合仪式；外部触发缺乏准入防洪闸门。
- **目标架构设计**：
  1. **类型化 DAG 委派图（取代硬编码研发角色）**：`TeamRunGraph` 支持任意通用角色标签与能力匹配（`capability_tags`：如 `research`、`triage`、`data_analysis`、`drafting`、`compliance_check`、`synthesis`），内置有向无环图校验、全局深度/扇出上限（可按团队策略配置而非写死 2 层）与循环检测（Loop Guard）。支持跨运行时混编（同团队内 `bot_llm`、`byoa_acp`、`herdr_terminal` 节点协同）。
  2. **上下文隔离交接（对标 Hermes `delegate_task`）**：子任务派发采用结构化交接包 `DelegationPacket`（`goal`、`scoped_context_refs`、`expected_output_schema`、`budget_slice`），**禁止透传父会话全量历史或无关凭据**；叶子节点默认禁用再次派生与修改全局设置权限。
  3. **Triage Intake 准入闸门（对标 Linear Triage & Asks）**：来自外部 IM、Webhook 或自动触发器的模糊请求先进入 `/inbox` Triage 队列（状态：`untriaged -> accepted | snoozed | declined | merged_duplicate`），支持确定性分诊路由规则自动分派，防止噪声事件直接污染活跃执行泳道。
  4. **5s ACK / 10s Heartbeat 响应 SLA（对标 Linear AgentSessionEvent）**：委派给外部 BYOA Agent、远程 `lares-node` 或子 Bot 的任务，必须在 **5 秒**内收到 `ACK`、每 **10 秒**收到活动心跳或结构化进度事件（`AgentInteractionState`）；超时未响应立即置为 `unknown` 并进入 `reconcile_required` 路径，绝不盲目重试（`ADR 0005`）。

### 2.5 短板 5：泛化非 Git `RunKernel` 与持久化 `RunCheckpointStore` 集成

- **现状缺陷**：`ReceiptGate.verify()`（`server/src/run-kernel/receipt-gate.ts:60-66`）强制要求 `WorktreeLease.local_dir` 与命令退出码，使非编程任务无法获得内核级 `ExecutionReceipt`；`RunCheckpointStore` 虽已存在却未接入 `ControlPlane` 通用 Run 断点续跑。
- **目标架构设计**：
  1. **泛化 `ExecutionLease` 与可插拔 `VerificationStrategy`**：
     - `ExecutionLease` 支持 4 种租约类型：`logical_lock`（通用知识/API 任务互斥锁）、`artifact_sandbox`（受限临时输出目录）、`remote_pty`（节点 PTY 会话）、`git_worktree`（仅限 Herdr/Dev-Host 研发扩展）。
     - `VerificationStrategy` 支持 5 种核验策略：`structured_output_schema`（JSON Schema 校验与摘要哈希）、`tool_receipt`（工具/MCP 调用出参存证）、`api_assertion`（外部回调/状态断言）、`human_attestation`（人工验收签名）、`worktree_command`（研发测试命令验收）。所有策略统一签发加密签名 `ExecutionReceipt`，满足 `AGENTS.md` #6 `Goal` 显式 `CompletionEvidence` 约束。
  2. **`RunCheckpointStore` 全量接入 `ControlPlane`**：
     - 将 `server/src/run-kernel/checkpoint.ts` 正式绑定为 `Run` 每步（Step/Turn）的唯一持久化断点存储（记录 `messages_snapshot`、`tool_ledger`、`scratchpad`、`guard_state`、`token_usage`），支持进程崩溃后无损恢复、暂停/继续与时间旅行分叉（`forkFromCheckpoint`）。
     - `runtime/worktree.ts` 的 `refs/pa/checkpoints/<run_ref>/<seq>` 仅作为 `lease_kind === 'git_worktree'` 时的附加代码快照钩子，不再承担控制面运行状态恢复职责。

### 2.6 短板 6：实时 Pre-Flight 预算预留、多 Provider 配额与不可篡改审计导出

- **现状缺陷**：并行扇出（Fan-out）缺少启动前预算预扣，易发生并发超支；`node/internal/quota` 仅解析 `.codex/sessions`，其他模型配额缺失且存在 `cost_state: 'unknown'` 盲区；审计日志缺乏防篡改导出。
- **目标架构设计**：
  1. **Pre-Flight 预算预留账本（Reserve-Commit-Release）**：结合现有 `assistant_budget_reservations` 与 `routines/budgets.ts`，在每次 `Run` 或 DAG 扇出节点启动前按预估上限执行原子预扣（软上限告警 + 硬上限拒绝）；Turn 结束后按实测消费差额精确结算并释放余量。支持 T3 风格双层配额展示（短周期突发桶 + 月度/日度总上限），按 `workspace / user / team / bot` 四级聚合。
  2. **多 Provider 配额与用量采集**：扩展 `gateway/` 与 `node/internal/quota` 采集器，统一接入 OpenAI、Anthropic、Google、BYOK 兼容网关的响应头速率限制与本地 CLI（Claude/Codex/Pi/Gemini）会话指标，消除单家依赖与 `unknown` 回填盲区。
  3. **不可篡改审计链与合规导出**：为 `assistant_audit_entries` 增加单调序号与前序哈希链字段（`prev_hash`, `entry_hash`），覆盖审批授权、常驻规则变更、跨机命令下发、DLP 拦截与预算超限事件；在 `/system?section=stats` 提供脱敏后的 `JSONL` / `CSV` 审计包导出（附校验摘要）。

### 2.7 短板 7：统一资产与记忆治理（`/memory approval` + ACL + 版本化）

- **现状缺陷**：资产分散在 Artifacts、AssetHub、Memory（2 套）、Skills（3 处）、PromptApps、Blueprints 六处；缺少 `draft | active | deprecated | archived` 生命周期、版本回滚历史、Team/Bot ACL，且记忆写入缺乏间接提示词注入防护。
- **目标架构设计**：
  1. **统一 `AgentAsset` 治理契约**：扩展 `@pa/contracts`（`asset-registry.ts` 与 `asset-uri.ts`），用统一资产包络覆盖全部 8 类资产 `artifact | workspace_file | memory | skill | prompt_app | blueprint | bot_preset | context_pack`，核心治理字段包括：`lifecycle`（`draft | active | deprecated | archived`）、`visibility`（`private | team | workspace | public`）、`acl_grants`（显式允许读取/挂载的 `bot_ref`/`team_ref` 列表）、`version`（不可变快照链 `asset_versions` 支持 Diff 与回滚），以及扩展后含 `cpk_` 前缀的 `ASSET_REF_RE = /^((?:art|ast|skl|mem|app|tpl|preset|cpk)_[A-Za-z0-9_-]{3,80})$/` 与统一 `lares://asset/<asset_ref>[@<version_id>][#anchor]` 引用语法。
  2. **`/memory approval` 写入闸门（对标 Hermes + 防范 OpenClaw 记忆投毒）**：来自外部 IM 渠道、网页抓取或非受信任子 Agent 的长期记忆变更（写入 `user_core` / `bot_core` 或团队共享知识库），默认不直接覆盖主记忆，而是生成 `pending_memory_proposal` 投递至 `/inbox` 与 `/assets?tab=knowledge&kind=memory` 审阅队列（支持差异对比、批准入库或拒绝丢弃），支持按 Workspace/Bot 配置 `/memory approval on | off`（高敏感默认 `on`）。

### 2.8 短板 8：生产级移动端伴侣壳

- **现状缺陷**：`apps/mobile/` 仅是孤立单测库、`apps/mobile-native/` 仅是占位桥接、`apps/web/src/components/mobile/` 另写一套移动端审批层，尚未形成端到端可用的生产移动端体验。
- **目标架构设计**：
  1. **单一 UI 底座 + 双宿主交付**：保留 `apps/web` 响应式 PWA（复用修复后的 4+1 `mobile-tabs.ts` 底栏与离线 outbox）作为 Web 移动端主交付物，并由 `apps/mobile-native/`（Capacitor）直接打包 `apps/web/dist` 提供原生能力（APNs/FCM 推送、生物识别解锁 `HTTP 423`、扫码 E2EE 配对、`appStateChange`/`networkStatusChange` `since_seq` 增量续传）。
  2. **收敛 `@pa/mobile` 与 `components/mobile/`**：把 `MobileCompanionApp` 的核心业务卡片（`NeedsYouRow`、Tier 2 `ApprovalSheet`、`ReconcileSheet`、`FleetMobile` 严格只读卡片「只看，不操作」、对标 Cindy 的「仍在运行」活性心跳条）收敛进 `@pa/ui-kit` / `apps/web` 移动端视图，消除两套并行组件。

---

## Part 3：分期实施路线图（P0–P4）与客观验收门禁

每一阶段实施均须遵守 `AGENTS.md` 硬性约束：每次提交均须显式声明 `LARES_WRITE_SCOPE` 且**受 `scripts/check-staged.mjs` 单次暂存 `<= 50` 条路径硬限制约束**（`staged.length > 50` 未声明范围将被直接拦截；跨多子域的大阶段须按子域拆分为多个 `<= 50` 路径的受控提交），经 `.githooks/pre-commit` 与 `scripts/check-staged.mjs` 拦截越界暂存，并产出脱敏后的 `temp/integration-test-runs/<run-id>/summary.json` 且 `status: "passed"`。

### 阶段总览与依赖关系

```text
P0（安全止血、Fail-Closed 修复、死残留清除与协议修正；<= 50 路径单批可合并）
 └─▶ P1（Lares/Herdr 边界解耦 + connectors-v2 / @pa/api-client / @pa/api-mocks + R2 前端与新 5+1 IA 收敛）
      └─▶ P2（服务端控制面收敛：1 套 Team、1 套 Trigger、1 套 ChannelGateway、非 Git RunCheckpoint）
           └─▶ P3（生产级治理补齐：RBAC + Standing-Grant、预算预扣、DAG SLA + Triage、资产/记忆审批）
                └─▶ P4（生产移动端壳、垂直/研发域插件化隔离与终态加固）
```

---

### Phase 0（P0）：安全止血、Fail-Closed 修正、死残留与协议修正

- **阶段目标**：在不触碰 `packages/contracts/`、`packages/api-client/` 与 `packages/api-mocks/` 的前提下，以小步精准写域（单次暂存严格 **`<= 50` 路径**）消除真正破坏 live Fail-Closed 的 `ConnectorsPage.tsx:123-158` 违约、死代码与构建残留、过期路由/标签引用以及 `node/internal/herdr/attach_unix.go:153` CLI 错误。（注：`EngineModelConfigPopover.tsx:314-525` 在 `!isMock` 下已实现 Fail-Closed 并把 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY` 严格门控于 `if (isMock)` 内，其内联 `MOCK_*` 与裸 `fetch` 抽取延至 P1 随 `MockRuntimeConfigTransport` 一并完成，避免 P0 破坏 `?mode=mock` 测试。）
- **准入条件（Entry Criteria）**：基线 `develop@d3cc933` 门禁（`bun run typecheck && bun run lint && bun run test`）全绿。
- **依赖顺序**：无前置阶段依赖；内部按 `残留删除/过期路由修复 -> ConnectorsPage Fail-Closed 修复与受影响测试同步 -> Go 节点 CLI 修正` 并行推进。
- **写域范围（`LARES_WRITE_SCOPE`，严格 `<= 50` 暂存路径）**：
  - 删除 `packages/bff-client/`、`apps/web/src/components/apparatus/`、`apps/web/src/components/bots/GlobalBotDock.tsx`
  - 修改 `apps/web/src/pages/connectors/ConnectorsPage.tsx`（移除 `defaultCatalogRecords()` 与 `.catch(() => undefined)`，基于现有 `fetch` 渲染 Fail-Closed `<ErrorState>`；`@pa/api-client` 与 `?mode=mock` 传输迁移延至 P1）
  - 同步更新 `apps/web/tests/` 中全部受 P0 删除、路由/底栏更新及 `ConnectorsPage` Fail-Closed 影响的测试（保留 `w11-bot-hero-pi-acp-login-jev.test.tsx` 与 `w12-macos-e2e-gate.spec.ts` 在 P0 不变，其 `EngineModelConfigPopover` `?mode=mock` 传输迁移归入 P1）：
    - `apps/web/tests/unit/w5-herdr-connectors-tasks.test.tsx`
    - `apps/web/tests/unit/w6a-live-interop.test.tsx`
    - `apps/web/tests/unit/mobile-tabs.test.ts`
    - `apps/web/tests/unit/apparatus-stage.test.tsx`（随 `components/apparatus/` 一并移除）
    - `apps/web/tests/unit/w5-rich-select-and-bot-dnd.test.tsx`（移除 `GlobalBotDock` 测试块，保留 `bot-dnd` 用例）
    - `apps/web/tests/unit/mobile-companion-pwa.test.tsx`（更新 `MOBILE_DOCK_ORDER` 与 `splitTabs().primary` 长度断言）
    - `apps/web/tests/unit/system-guide-polish-g.test.tsx`（对齐 `GuidePage` 路由断言）
    - `apps/web/tests/e2e/w6-live-fullstack.spec.ts`（对齐 `/workbench` 与 `global-bot-dock` 预期）
  - 修改 `apps/web/src/app-shell/{mobile-tabs.ts,ShellSidebar.tsx}`、`apps/web/src/pages/guide/GuidePage.tsx`、`apps/web/src/pages/plugin-pages/PageHost.tsx`、`apps/web/src/pages/bots/profile/BotProfilePage.tsx`
  - 修改 `desktop/capsule.go`（`:107`）、`node/internal/herdr/attach_unix.go`（`:153` 改为 `herdr agent attach <TARGET> [--takeover]`）与 `node/internal/server/raw_stream_test.go`（`:242`）
  - **边界声明**：`packages/contracts/`、`packages/api-client/`、`packages/api-mocks/` 以及 `EngineModelConfigPopover.tsx` 的内联 `MOCK_*`/裸 `fetch` 迁移均**不纳入 P0 写域**（统一移至 P1），避免跨包契约变更引发 P0 `check-staged.mjs` / `typecheck` 死锁或 `w11`/`w12` `?mode=mock` 回归。
- **`AGENTS.md` 不变量核验**：
  - `ConnectorsPage.tsx` 在未带 `?mode=mock` 且后端不可用时必须基于现有 `fetch` 渲染显式 `<ErrorState>` 错误/重试横幅，严禁渲染 `defaultCatalogRecords()` 假卡片或 `.catch(() => undefined)` 吞错；
  - `EngineModelConfigPopover.tsx:314-525` 在 `!isMock` 下维持既有 Fail-Closed `<ErrorState>`，且 `MOCK_*` 严格受限于 `if (isMock)`（其主包内联清理随 `MockRuntimeConfigTransport` 在 P1 落地）；
  - Go 测试严格使用 `CGO_ENABLED=0 go test -count=1 ./...`（**零 `-race`**）；
  - 严格遵守 `scripts/check-staged.mjs` 每次提交暂存路径 `<= 50` 限制及 `node scripts/check-ui-selectors.mjs`（零裸选择器、零硬编码 hex、零原生 `<select>`）。
- **客观验收门禁命令与证据**：
  1. `rg -n "defaultCatalogRecords" apps/web/src` 与 `rg -n "GlobalBotDock|components/apparatus" apps/web/src` 均返回空（仅 `HostManagementView.tsx:179` 注释若未在 P0 清理则不产生运行时引用，建议一并清理）；`ls packages/bff-client apps/web/src/components/apparatus apps/web/src/components/bots/GlobalBotDock.tsx` 确认不存在；
  2. `bun run verify`（执行 `scripts/run-verification.mjs` 含 `docs-index`、`typecheck`、`lint`、`test-server`、`test-client`、`test-go`、`build`、`e2e-axe-matrix`），确认 `temp/integration-test-runs/<run-id>/summary.json` 输出 `"status": "passed"`。

---

### Phase 1（P1）：Lares/Herdr 执行解耦、连接器/资产契约与 Mock 迁移及 R2/5+1 IA 收敛

- **阶段目标**：彻底切断控制面直连 `herdr.sock` 的旁路；在 `@pa/contracts` / `@pa/api-client` / `@pa/api-mocks` 统一落盘 `lares.connector.v2`、`lares.asset_registry.v1`、`ConnectorsTransport`、`runtime-config-api.ts`（`/v1/runtimes/*` + `/v1/kernel/jev-policy`）与 `MockConnectorsTransport` / `MockRuntimeConfigTransport`（默认 `?mode=mock` 场景 ID 统一为 `'agent_team_ops'`），完成 `ConnectorsPage.tsx` 与 `EngineModelConfigPopover.tsx`（含剥离内联 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY` 与更新 `w11`/`w12` 测试）的传输层迁移；并将 R2 三大核心前端面、新 `5+1 IA`（含 `openspec` / `ADR 0009`）与 `todo/tasks` 任务组件树收敛到位。
- **准入条件**：P0 验收门禁通过。
- **依赖顺序**：
  1. `FleetHerdrCoreClient` DB 持久化 -> 切换 `server/src/main.ts:60` 并移除 `SocketHerdrCoreClient` / `HerdrWorkspaceSync` 直连 + 明确 `herdr.Resize` 回退 `native` PTY 契约；
  2. `@pa/contracts` 新增 `connectors-v2.ts`（`lares.connector.v2`）与 `asset-registry.ts`（`lares.asset_registry.v1` + 含 `cpk_` 的 `ASSET_REF_RE`）-> `@pa/api-client` 新增 `ConnectorsTransport` 与 `runtime-config-api.ts`（`/v1/runtimes/*`、`/v1/kernel/jev-policy`）-> `@pa/api-mocks` 新增 `src/connectors-mock.ts`（`MockConnectorsTransport` 9+1 预设矩阵）与 `src/runtime-config-mock.ts`（`MockRuntimeConfigTransport`），统一 `isMockRequested`/`isMockModeEnabled` 并将默认场景 ID 切换为 `'agent_team_ops'` -> 将 `ConnectorsPage.tsx`、`EngineModelConfigPopover.tsx`（删除 `:94-160` 内联 `MOCK_*` 与裸 `fetch`）及 `transport-mode.ts` 正式迁移至 `@pa/api-client` + `@pa/api-mocks`，并同步更新 `apps/web/tests/unit/w11-bot-hero-pi-acp-login-jev.test.tsx` 与 `apps/web/tests/e2e/w12-macos-e2e-gate.spec.ts`；
  3. Web 与规范收敛：提交 `openspec` / `ADR 0009` 固化新 5+1 导航决议（替换 `one-person-company-architecture.md` 旧版 5+1）并更新 `scenes.ts` -> `AssetsBrowser` 修复 v1/v2 冲突 -> `PromptComposer` 统一 `ThreadComposer`、`CenteredAgentBar`（修复 `ComposerToolbar.picker`、合并双模型选择器）与 `ThreadChatView` -> 合并 `components/todo/` 与 `components/tasks/`。
- **写域范围（`LARES_WRITE_SCOPE`；按后端解耦、契约与传输层、Web 收敛三批受控提交，每次提交暂存路径均控制 `<= 50` 符合 `scripts/check-staged.mjs`）**：
  - `server/src/main.ts`、`server/src/runtime/{herdr-core.ts,fleet-herdr-client.ts,herdr-workspace.ts}`、`node/internal/herdr/herdr.go`
  - `packages/contracts/`、`packages/api-client/`、`packages/api-mocks/`、`packages/ui-kit/src/{bots.tsx,composer/}`
  - `apps/web/src/app-shell/scenes.ts`、`apps/web/src/lib/transport-mode.ts`、`apps/web/src/pages/{connectors/ConnectorsPage.tsx,library/}`、`apps/web/src/components/{ThreadComposer.tsx,composer-toolbar/,bots/CenteredAgentBar.tsx,todo/,tasks/}`、`apps/web/src/pages/fleet/{FleetHerdrPanes.tsx,ThreadChatView.tsx}`、`apps/web/tests/`（含 `w11-bot-hero-pi-acp-login-jev.test.tsx` 与 `w12-macos-e2e-gate.spec.ts`）
  - `openspec/`、`docs/adr/`（新增 `ADR 0009` 及索引同步）
- **`AGENTS.md` 不变量核验**：
  - `lares-node` 维持零监听端口（所有 Herdr RPC 经由 `FleetHub -> stdio NDJSON`）；
  - 保留 `apps/web/src/pages/fleet/XtermTerminalView.tsx` 懒加载 `@xterm/xterm` 例外及栅格逃生口，禁止在 `PromptComposer`/`CenteredAgentBar` 引入任何受限重型编辑器或状态库；
  - 全部新增/改动连接器与运行时预设在非 `?mode=mock` 生产构建中经 `loadDevMocks` 懒加载边界隔离（零 mock 字节打入主包）；每次提交满足 `scripts/check-staged.mjs`（`<= 50` 暂存路径）。
- **客观验收门禁命令与证据**：
  1. `rg -n "SocketHerdrCoreClient|HerdrWorkspaceSync" server/src` 与 `rg -n "MOCK_PI_CONFIG|MOCK_ACP_ITEMS|MOCK_JEV_POLICY" apps/web/src` 均确认返回空；
  2. `rg -n "assets-toggle-tree|assets-toggle-preview" apps/web/src/pages/library` 确认测试 ID 唯一无碰撞；
  3. 新增 Playwright E2E 验证连接器 9+1 态预设矩阵、`'agent_team_ops'` 默认场景与 `?mode=mock` Fail-Closed，复测 `w11-bot-hero-pi-acp-login-jev.test.tsx` 与 `w12-macos-e2e-gate.spec.ts`，运行 `bun run verify` 产出 `temp/integration-test-runs/<run-id>/summary.json`（`status: "passed"`）。

---

### Phase 2（P2）：Control Plane 服务端收敛与非 Git 运行内核泛化

- **阶段目标**：消除服务端多套并行孤岛（3 套 Team 合并为 1、4 套调度合并为 1、3 套连接器/渠道合并为 1、3 套 Checkpoint 收敛、拆分 `core.ts`），并将 `RunKernel` 从 Git `WorktreeLease` 解耦以完整支持通用非 Git Agent 运行与断点恢复。
- **准入条件**：P1 验收门禁通过，前后端传输层已收敛至 `@pa/api-client`。
- **依赖顺序**：
  1. 泛化 `run-kernel/`（`ExecutionLease` + `VerificationStrategy`）并接入 `RunCheckpointStore` 至 `ControlPlane` 执行循环；
  2. 合并 `routines/` + `events/` + `proactive/` + `scheduler.ts` 为 `TriggerDispatcher`（含 Zero-LLM 模式与 DLQ），同步挂载统一后的 `AutomationPage`；
  3. 合并 `connectors.ts` + `connectors-office/` + `channels/` 为 `ChannelGateway` + `ConnectorRegistry`（修复 `http/server.ts:1374-1388` 混拼输出，上线可配置 DLP）；
  4. 合并 `teams/` + `social/` 核心群聊协作（消除 `from-playbook.ts` 研发 4 席硬编码），模块化拆分 `core.ts` 并合并前端 `/inbox`、Bot/Team 管理与 `/connectors` 设置项。
- **写域范围（`LARES_WRITE_SCOPE`；按子域拆分为 `<= 50` 暂存路径的受控提交，遵守 `scripts/check-staged.mjs`）**：
  - `server/src/{core.ts,team-playbooks.ts,connectors.ts}`、`server/src/{run-kernel,teams,social,routines,events,proactive,channels,connectors-office,http,db}/`
  - `apps/web/src/pages/{bots,agents,connectors,automation,system}/`、`apps/web/src/features/proactive/`、`apps/web/src/components/inbox/`
  - `packages/contracts/`、`packages/api-client/`、`packages/api-mocks/`
- **`AGENTS.md` 不变量核验**：
  - 严格执行 `yeisme-evolutionary-change-policy`：数据库迁移仅做向后兼容增量扩展，不破坏现有公开 API 基本字段；
  - 外部状态 `unknown` 严格走对账路径（`HerdrReconcilePort` 基于 `FleetHub` 与 `Outbox` 实证），绝不自动重放副作用；
  - 锁屏状态下 `ChannelGateway` 强制退回计数级脱敏或阻断外发，SSRF 固定出站解析校验持续生效；每次提交控制 `<= 50` 暂存路径（`scripts/check-staged.mjs`）。
- **客观验收门禁命令与证据**：
  1. `bun run db:check && bun run db:migrate`（同时覆盖 PGlite 与配置可选 PostgreSQL 验证）；
  2. `bun run test:server` 验证非 Git 通用 Run 通过 `VerificationStrategy` 产出 `ExecutionReceipt` 并经 `RunCheckpointStore` 完成崩溃恢复与分叉；
  3. `bun run verify` 全量通过并写入 `temp/integration-test-runs/<run-id>/summary.json`（`status: "passed"`）。

---

### Phase 3（P3）：生产级通用 Agent 治理能力补齐

- **阶段目标**：补齐面向多成员生产运营的 4 项硬核治理支柱：Workspace RBAC 与 Standing-Grant 授权账本、Pre-Flight 预算预扣与多厂商配额/防篡改审计、DAG 委派 SLA + Triage 准入闸门、统一资产版本/ACL 与 `/memory approval` 写入闸门。
- **准入条件**：P2 验收门禁通过（服务端已具备单一 Team/Trigger/Channel/Checkpoint 脊柱）。
- **依赖顺序**：
  1. `auth/` 多租户 `workspaces`/`workspace_members` RBAC 与 `assistant_approval_grants`（`top_level_only` 守卫）落地；
  2. `usage/` + `gateway/` + `node/internal/quota` Pre-Flight 预算预扣、多厂商配额采集与哈希链审计导出落地；
  3. `teams/` DAG 委派图 + 上下文隔离交接 + Triage 准入闸门 + 5s ACK / 10s Heartbeat SLA 落地；
  4. `assets-hub/` + `memory/` + `skills/` 统一资产治理模型、ACL 与 `/memory approval` 提案队列落地，同步更新前端 `LibraryPage`、`Inbox` 与 `SystemPage`。
- **写域范围（`LARES_WRITE_SCOPE`；按子域拆分为 `<= 50` 暂存路径的受控提交，遵守 `scripts/check-staged.mjs`）**：
  - `server/src/{auth,http/auth.ts,usage,gateway,teams,triage,assets-hub,memory,skills,artifacts.ts,db}/`
  - `node/internal/quota/`
  - `packages/contracts/`、`packages/client-core/`、`packages/api-client/`、`packages/api-mocks/`
  - `apps/web/src/pages/{library,system,bots,agents}/`、`apps/web/src/components/inbox/`
- **`AGENTS.md` 不变量核验**：
  - `top_level_only` 测试必须证明子 Agent 无法修改或创建常驻授权规则；
  - 外部渠道/非受信任来源触发的记忆写入在 `/memory approval` 开启时必须被拦截在提案态；
  - 审计导出与所有集成证据落盘强制执行脱敏器，零密钥/个人敏感路径泄漏；每次提交控制 `<= 50` 暂存路径（`scripts/check-staged.mjs`）。
- **客观验收门禁命令与证据**：
  1. 新增集成测试覆盖：RBAC 越权拒绝（403）、`top_level_only` 越权阻断、DAG 5s/10s 超时转 `unknown` 对账、并发扇出 Pre-Flight 预算拒绝超支、`/memory approval` 注入阻断；
  2. `bun run verify` 全量通过并写入 `temp/integration-test-runs/<run-id>/summary.json`（`status: "passed"`）。

---

### Phase 4（P4）：生产级移动端壳、垂直/研发域插件化隔离与终态加固

- **阶段目标**：交付可生产使用的移动端伴侣壳（PWA + Capacitor），将研发专属（`gitx`/worktree/研发剧本/`GitDiffPane`）与垂直行业能力（`commerce/`/`media/`/`scenarios/`/`OfficeScene`/`photos`）彻底外置为可选扩展，并完成全仓终态安全与性能压测加固。
- **准入条件**：P3 验收门禁通过。
- **依赖顺序**：
  1. 收敛 `apps/mobile/`、`apps/mobile-native/` 与 `apps/web/src/components/mobile/`，打通 Web Push、APNs/FCM、E2EE 配对、生物识别 `423` 解锁与 `since_seq` 离线恢复；
  2. 将软件研发域扩展（`worktree`、`gitx`、`TEAM_PLAYBOOKS` 研发剧本、`AcpTeamShowcaseMock` 研发场景、`GitDiffPane`）迁入显式 `dev-host` / Herdr 扩展边界；将 `commerce/`、`media/`、`scenarios/` 与 `OfficeScene`/`photos/` 迁入可选插件/扩展视图；
  3. 清理 `App.tsx` 遗留重定向表至最小兼容集，执行全量桌面打包验证、性能基准（对标 `workbench-ia.md` < 20ms 帧预算）与全量 E2E + Axe 无障碍门禁。
- **写域范围（`LARES_WRITE_SCOPE`；按子域拆分为 `<= 50` 暂存路径的受控提交，遵守 `scripts/check-staged.mjs`）**：
  - `apps/mobile/`、`apps/mobile-native/`、`apps/web/src/components/mobile/`、`apps/web/src/App.tsx`
  - `apps/web/src/pages/{audit/OfficeScene.tsx,library/photos/,fleet/GitDiffPane.tsx}`、`apps/web/src/components/{market,media}/`
  - `server/src/{commerce,media,scenarios}/`、`node/internal/gitx/`、`packages/api-mocks/`、`desktop/`
- **`AGENTS.md` 不变量核验**：
  - 桌面打包 `bun run build:desktop` 与节点 `bun run build:node` 全平台遵循 `CGO_ENABLED=0`，构建产物不入 Git 暂存区；
  - 移动端 Fleet 视图严格保持只读（「只看，不操作」），敏感配置与预览转发严格 Origin 隔离；
  - 全仓无任何 `-race` 调用、无禁用编辑器依赖、无裸 CSS 选择器/硬编码 hex/原生 `<select>`；每次提交控制 `<= 50` 暂存路径（`scripts/check-staged.mjs`）。
- **客观验收门禁命令与证据**：
  1. `bun run build && bun run build:desktop`（验证端到端无警告构建与静态二进制产物）；
  2. `bun run verify`（含 `apps/web/tests/e2e/viewport-matrix.spec.ts`、`four-state.spec.ts`、`reduced-motion.spec.ts`、`contrast-axe.spec.ts`、`desktop` 与 `node` `CGO_ENABLED=0` Go 测试、`mobile` 与 `mobile-native` 测试），产出终态 `temp/integration-test-runs/<run-id>/summary.json`（`status: "passed"`）。

---

## 附录：验收门禁通用证据规范

所有 P0–P4 阶段集成门禁均统一通过 `node scripts/run-verification.mjs`（或阶段子集包装脚本复用 `scripts/redact-output.mjs`）生成标准证据目录：

- **落盘路径**：`temp/integration-test-runs/<run-id>/`
- **必备文件**：
  - `summary.json`（`schema: "yeisme.integration_test_run.v1"`，含 `commit`、`dirty` 源码绑定字段与 `"status": "passed"`）
  - `command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/`（经 `createRedactor()` 自动脱敏）
- **PR 阻断规则**：任何改动提交至受保护分支前，必须随附对应阶段 `"status": "passed"` 的 `summary.json` 引用，并经 `.githooks/pre-commit`（`scripts/check-staged.mjs`）与 `node scripts/check-docs.mjs` 校验通过。
