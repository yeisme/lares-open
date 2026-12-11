status: frozen
owner: agent/lares
updated: 2026-12-07
openspec: openspec/changes/lares-wave15-closeout-and-herdr-bridge-v1

# ADR 0009：5+1 信息架构收敛与 Herdr 双模式导航

> **后续局部修订（2026-12-07）**：请同步参阅 [ADR 0010：Web vNext 目录树壳层、双槽固定画布与混合蜂群架构](./0010-web-vnext-directory-tree-and-beeswarm.md)。ADR 0010 正式将 Web 端默认落点 `/` 修订为 `/bots`（`needsYou > 0` 时顶部自动浮现 Human Decisions 条），将导航壳层演进为单一 256px 目录树侧栏（顶级 `5+1` 保持 `nav-*`、嵌套子节点使用 `tree-*`）与双槽固定画布，并统一自动化查询串为 `/agents?mode=automation`；本 ADR 锁定的 `5+1` 顶级槽位、`/inbox` 作为槽位 #1（`nav-inbox`）、`desktop/capsule.go` 默认 `"/inbox"`、移动端 `4+1` 底栏、`fleet` 的 `rail: 'none'` 边界与 Wave 18 外部书签兼容重定向均保持不变。

## 背景与真源边界

在 `origin/develop@a2afc3a` 基线上，导航与信息架构（IA）存在多代口径叠加与失效引用：

1. [ADR 0001：信息架构单一真源](./0001-ia-single-source.md) 定义的是 Workbench 三栏 L1–L3 合屏语义真源（`docs/design/workbench-ia.md`），并未定义全局主侧栏 `5+1` 槽位。
2. [ADR 0003：Workbench 转正范围](./0003-workbench-fate.md) 曾冻结 `/workbench` 入口与旧版 `SCENES` 不变；此后 [单人公司架构方案](../architecture/one-person-company-architecture.md) §4 定义了早期的 `dispatch / bots / teams / quests / assets + system` 侧栏。
3. Wave 13 后，`apps/web/src/App.tsx` 已将 `/workbench` 重定向至 `/bots`，但 `apps/web/src/app-shell/scenes.ts:47-58` 主侧栏膨胀为 **6 个 `'main'` 项**（`inbox`、`bots`、`agents`、`automation`、`connectors`、`assets`）+ 1 个 `'foot'` 项（`system`）+ 3 个 `'none'` 项（`teams`、`fleet`、`stats`），突破了 `5+1` 认知上限；同时 `apps/web/src/app-shell/mobile-tabs.ts:4,20` 仍引用已退场的 `'workbench'`，导致 `splitTabs()` 丢弃首项后只渲染 3 个主标签。
4. 多处内部组件与桌面/PWA 资源仍硬编码旧路由：包括 `ShellSidebar.tsx:159,184`、新增核验发现的 `Hotbar.tsx:77`、PWA `manifest.webmanifest:25`、`sw.js:87,124`、`apps/web/src/auth/auth-client.ts:41`（`pairingLink` `#/dispatch`）、`GuidePage.tsx:50,54,68,78,92`、`PageHost.tsx:71`、`BotProfilePage.tsx:90`、`ThreadMoreMenu.tsx:28`、`BotManagement.tsx:232`、`notify-center.ts:90,117,132,165,180`、`DecideCards.tsx:107,185`、`AssetHubPanel.tsx:339,345`（`/media` 与 `#/media`）、`asset-actions.ts:149`、`desktop/capsule.go:107` 等。

因此，本 ADR 正式确立以下真源边界：**正式取代 [单人公司架构方案](../architecture/one-person-company-architecture.md) §4 的旧版 `5+1` 侧栏列表，并更新 [ADR 0003](./0003-workbench-fate.md) 中关于 `/workbench` 与 `SCENES` 冻结范围的边界（正式将 `/workbench` 收口退场至 `/inbox` 与 `/bots`）；同时完整保留 [ADR 0001](./0001-ia-single-source.md)（L1–L3 合屏语义）与 [ADR 0005](./0005-agent-team-ux.md)（按 `role` 分组、未知只对账、TUI 仅作抽屉逃生口）**。

## 决策

### 1. 锁定桌面端 `5+1` 主导航模型（`scenes.ts`）

`apps/web/src/app-shell/scenes.ts` 严格锁定为 **5 个主导航槽位（`rail: 'main'`）+ 1 个底部设置槽位（`rail: 'foot'`）**，`automation` 合并进 `agents`（保留 `/automation` 别名高亮 `nav-agents`），`teams` 归属于 `bots`（移除 `bots.also` 中误挂的 `'/fleet'` 与 `'/machines'`）：

| 规范槽位（`5+1` IA） | `key` / `testId` | 规范路由 | `rail` | `also` 高亮路由 | 承载范围与来源合并 |
|---|---|---|---|---|---|
| **主 1：收件箱** | `inbox` / `nav-inbox` | `/inbox` | `'main'` | `[]` | `OmnichannelInbox` + T3 `TriageIntake` 队列 + `NeedsYouStrip` 全局分诊入口 + `BotsNav` `InboxView` 投影来源（承接原 `workbench`/`dispatch`/`today`/`approvals` 分诊心智） |
| **主 2：Bots 与 Teams** | `bots` / `nav-bots` | `/bots` | `'main'` | `['/teams']` | `BotsPage` + `BotChat` + `Teams`（`/teams`、`/teams/:ref/:tab?`）+ 统一 `BotsManagePage`/`TeamsManagePage`（遵循 ADR 0005 按 `AgentTeamMember.role` 分组泳道） |
| **主 3：调度与自动化** | `agents` / `nav-agents` | `/agents` | `'main'` | `['/automation']` | `AgentsPage`（任务分发 + `?mode=lanes` + `RunDrawer` `?run=:ref`）+ `AutomationPage`（`/agents?view=automation` 子标签，承载 `TriggerDispatcher` 与领域卡片） |
| **主 4：连接器** | `connectors` / `nav-connectors` | `/connectors` | `'main'` | `[]` | `ConnectorsPage`（`lares.connector.v2` 单一连接器中心；P2 吸收 `SystemPage` 内 `ConnectorsPanel`/`ChannelsPanel`/`TelegramBridgePanel`） |
| **主 5：资料与资产** | `assets` / `nav-assets` | `/assets` | `'main'` | `[]` | `LibraryPage`（默认 `?lens=registry` `lares.asset_registry.v1` 注册表；`photos/`/`spatial/` 隔离至 `?lens=gallery`；P3 吸收 `SkillAssets`/`MemorySkillStudio`） |
| **底 +1：设置与统计** | `system` / `nav-system` | `/system` | `'foot'` | `['/stats']` | `SystemPage`（安全、Standing-Grant 台账、设备锁、BYOK、MCP 客户端、插件）+ `AuditPage`（`/stats` 或 `/system?section=stats`） |

### 2. 锁定 `/fleet` 双产品上下文切换模式

- `fleet` 保持 `rail: 'none'`（`also: ['/machines']`），不占用 `5+1` 主侧栏槽位。
- `apps/web/src/app-shell/ShellSidebar.tsx` 维持双产品上下文模式 `ShellMode = 'lares' | 'herdr'`：
  - 当处于 `lares` 模式切至 `herdr` 时，导航至 `/fleet`（`HerdrContextMenu` 承载 `?view=hosts|threads|services`）；
  - 当从 `herdr` 模式切回 `lares` 时，**统一导航至 `/inbox`**（替换当前 `ShellSidebar.tsx:159` 硬编码的 `'/workbench'`，并删除 `:184` 死分支 `s.key === 'workbench'`）。
- 终端透传视图 `XtermTerminalView.tsx` 严格遵守 `AGENTS.md` #2 定向豁免与 [ADR 0005](./0005-agent-team-ux.md) 决策三，仅在 `/fleet` 按需懒加载作为抽屉逃生口，并保留 `TerminalView.tsx` 栅格回退。

### 3. 锁定移动端 `4+1` 底栏（`mobile-tabs.ts`）

- `apps/web/src/app-shell/mobile-tabs.ts` 将 `PRIMARY_TAB_KEYS` 修正为 `['inbox', 'bots', 'agents', 'assets'] as const`（替换失效的 `'workbench'`），`MOBILE_DOCK_LABELS` 增加 `inbox: '收件箱'`，`MOBILE_DOCK_ORDER` 更新为 `['inbox', 'bots', 'agents', 'assets', 'nodes']`。
- 确保 `splitTabs().primary.length === 4`，第 5 格 `'nodes'` 统一收纳 `connectors`、`system`、`fleet` 与 `stats` 折叠抽屉入口；`AppShell.tsx:132` 的 `needsYou` 角标同步迁移至 `inbox` 槽位。

## 考虑过的方案

- **采用：`5+1` 收敛（`automation` 并入 `agents`，`teams` 留属 `bots`，`/fleet` 独立上下文模式）。** 将主侧栏严格收口在 5 个高频业务心智（收件、会话编队、执行自动化、外部连接、资产知识）+ 1 个系统治理底栏，既消除 6+1 膨胀与 `mobile-tabs.ts` 断链，又保证手动调度与自动触发在同一任务心智下闭环。
- **拒绝：保留 `6+1`（`automation` 独立占据主侧栏）。** 破坏 5+1 认知上限，且割裂手动分发（`/agents`）与定时/事件触发（`/automation`）的统一执行记录与 `RunDrawer` 溯源体验。
- **拒绝：沿用旧版 `dispatch / teams / quests` 三分法。** 与已合入的 `OmnichannelInbox`、`Unified Bots+Teams`（`ADR 0005`）和 `ConnectorsPage`（PR #77）现实代码结构冲突。
- **拒绝：将 `/fleet` 并入主侧栏第 6 项。** 会把通用个人管家与多机/Herdr 宿主机基础设施混为一谈，违背双产品正交解耦原则（`docs/architecture/lares-herdr-dual-product-architecture.md`）。

## 路由迁移、兼容别名与回滚策略

### 1. Wave 15A 内部过期路由立即清零清单

Wave 15A 必须消除内部代码、PWA 资源与桌面宿主对退场路由的硬编码跳转（不得依赖 `App.tsx` 兜底重定向）：

| 现存过期引用 | 实证仓库位置 | 替换目标 | 关联测试 |
|---|---|---|---|
| `'/workbench'` | `apps/web/src/app-shell/ShellSidebar.tsx:159,184` | 切换跳转 `'/inbox'`；删除 `:184` `s.key === 'workbench'` 分支 | `w6-live-fullstack.spec.ts` |
| `'/workbench'` | `apps/web/src/app-shell/Hotbar.tsx:77` | `case 'inbox'` 改为 `navigate('/inbox')` | Hotbar 快捷键/单元测试 |
| `'workbench'` | `apps/web/src/app-shell/mobile-tabs.ts:4,6-12,20` | `PRIMARY_TAB_KEYS = ['inbox', 'bots', 'agents', 'assets']`；`MOBILE_DOCK_ORDER` 首项改为 `'inbox'` | `mobile-tabs.test.ts`、`mobile-companion-pwa.test.tsx` |
| `'./#/workbench'` / `'#/workbench'` | `apps/web/public/manifest.webmanifest:25`、`apps/web/public/sw.js:87,124` | `'./#/inbox'` / `'#/inbox'` | `mobile-companion-pwa.test.tsx`、`web-push-live.spec.ts` |
| `'#/workbench'` / `'#/dispatch'` / `'#/market'` / `'#/media'` | `apps/web/src/pages/guide/GuidePage.tsx:50,54,68,78,92,145,171,315` | 更新为 `'#/inbox'`、`'#/bots'`、`'#/agents'`、`'#/assets'`（标题由「工坊」更新为「收件箱」） | `system-guide-polish-g.test.tsx` |
| `'/media'` / `'#/media'` | `apps/web/src/pages/library/AssetHubPanel.tsx:339,345` | `'/assets?lens=gallery'` / `'#/assets?lens=gallery'` | `work-and-assets-polish.test.tsx:414` |
| `'/dispatch'` | `apps/web/src/pages/plugin-pages/PageHost.tsx:71` | `navigate('/inbox')` | `page-slots.test.tsx` |
| `'/dispatch'` / `'/dispatch?focus=...'` | `apps/web/src/components/office/NeedsYouStrip.tsx:45,62,87` | `'/inbox'` 与 `` `/inbox?focus=${encodeURIComponent(item.ref)}` `` | `dispatch-inbox-row.test.tsx` |
| `'/dispatch?show=live'` | `apps/web/src/components/RunReplayView.tsx:85`、`BotsPage.tsx:1328`、`apps/web/src/pages/bots/ThreadMoreMenu.tsx:28` | `'/agents'`（或 `'/agents?mode=lanes'`） | `replay.spec.ts` |
| `'/dispatch?show=inbox'` / `'#/dispatch'` | `apps/web/src/lib/notify-center.ts:117`、`apps/web/src/lib/notify.ts:11,39`、`apps/web/src/auth/auth-client.ts:41`（`pairingLink`） | `'/inbox'` / `'#/inbox'` | `fixed-notice-bar.test.tsx`、`proactive-notices.test.tsx` |
| `'/market'` / `'/market?tab=...'` | `BotDialogs.tsx:795`、`BotManagement.tsx:232`、`BotsPage.tsx:2194`、`MarketSummonDrawer.tsx:123` | `'/bots?view=manage'` 或 `'/assets'`（模板/预设域） | `bots-persona-market.test.ts` |
| `'/quests?tab=decide'` | `apps/web/src/pages/audit/DecideCards.tsx:107,185`、`apps/web/src/lib/notify-center.ts:90,132,165,180` | `'/inbox'`（`notify-center.ts:165,180` 为 `'/inbox?focus=...'`；同步更新 `audit-intents-link` 引导文案指向收件箱） | `DecideCards` / `audit`、`fixed-notice-bar.test.tsx`、`proactive-notices.test.tsx` |
| `` `/runs/${encodeURIComponent(...)}` `` | `BotProfilePage.tsx:90`、`asset-actions.ts:149`、`bots-route.ts:72`、`side-pane.ts:46,114`、`app-shell/hotbar-actions.ts:34`、`Hotbar.tsx:311`、`thread-attention.ts:112`、`event-cues.ts:40-41`（另 `event-cues.ts:36` 含 `'#/quests?tab=decide'`；未挂载的 `features/proactive/components/OutcomeReportPanel.tsx:112` 含 `#/runs/...` 并将在 `W16-2b` 删除） | `` `/agents?run=${encodeURIComponent(...)}` ``（由 `AgentsPage.tsx:78-83` `RunDrawer` 消费；`event-cues.ts:36` 同步改为 `'#/inbox'`；`OutcomeReportPanel.tsx:112` 同步清理为 `#/agents?run=...`） | `side-pane.test.tsx`、`event-cues.test.ts` |
| `"/dispatch"` | `desktop/capsule.go:107` | `"/inbox"` | `desktop/capsule_test.go:254` |

### 2. `App.tsx` 兼容别名与 P4 裁剪计划

当前 `apps/web/src/App.tsx:89-137` 共有 `index`/`*` 默认跳转及 **26 条历史重定向路由**（`:90` `workbench` + `:112-136` 25 条）。演进期间采用两阶段收口：

1. **Wave 15B（P1 过渡期保留兼容别名，切换目标落点）**：
   - `index`（`:89`）与 `*`（`:137`）由 `/bots` 切换至 `/inbox`（或按入口收敛策略保持 `/inbox` 作为板级首屏）；
   - `workbench`（`:90`）、`dispatch`（`:112`）、`today`（`:114`）、`approvals`（`:118`）重定向目标统一指向 `/inbox`；
   - `automation` 保留深链重定向至 `/agents?view=automation`（并在 `scenes.ts` 由 `agents.also` 高亮）；
   - `work`/`quests`/`tasks`/`routines`/`goals`/`runs/:ref` 重定向至 `/agents`（`runs/:ref` 保留 query 透传 `?run=:ref`）。
2. **Wave 18（P4 终态裁剪）**：
   - 保留高价值外部书签兼容别名：`workbench`、`/dispatch`、`today` -> `/inbox`；`automation` -> `/agents?view=automation`；`runs/:ref` -> `/agents?run=:ref`；`library` -> `/assets`；`settings` -> `/system`。
   - 正式下线并移除其余已退场/插件化遗留重定向：`base`、`work`、`quests`、`tasks`、`routines`、`approvals`、`goals`、`stage`、`market`、`apps`、`templates`、`cockpit`、`cockpit/:thread`、`runs`、`machines`、`media`、`archive`、`audit`、`commerce`、`safety`。

### 3. 回滚策略

本决策仅涉及前端路由表、导航配置、`desktop/capsule.go` 默认字符串与 PWA 清单，**不涉及数据库表结构破坏性迁移**：
- 若 Wave 15B 切换后发生高优先级深链回归，可在单个 PR 内将 `scenes.ts` 恢复 `automation` 主项或回退 `App.tsx` 对应 `<Redirect>` 目标，无需回滚后端或数据库；
- 唯一兼容前置要求：同步保留 `scenes-navigation.test.ts`、`w8-automation-kernel-ui.test.tsx` 与 `lares-ia.spec.ts` 中对应的断言映射版本。

## 影响

- **直接受影响仓内文件**：`apps/web/src/app-shell/{scenes.ts,mobile-tabs.ts,ShellSidebar.tsx,Hotbar.tsx,AppShell.tsx,hotbar-actions.ts}`、`apps/web/src/App.tsx`、`apps/web/src/auth/auth-client.ts`、`apps/web/src/pages/{guide/GuidePage.tsx,plugin-pages/PageHost.tsx,audit/DecideCards.tsx,library/AssetHubPanel.tsx,library/asset-actions.ts,bots/profile/BotProfilePage.tsx,bots/ThreadMoreMenu.tsx,bots/BotManagement.tsx,bots/BotsPage.tsx,bots/BotDialogs.tsx}`、`apps/web/src/components/{office/NeedsYouStrip.tsx,RunReplayView.tsx,market/MarketSummonDrawer.tsx}`、`apps/web/src/features/proactive/components/OutcomeReportPanel.tsx`、`apps/web/src/lib/{notify-center.ts,notify.ts,bots-route.ts,side-pane.ts,thread-attention.ts,event-cues.ts}`、`apps/web/public/{manifest.webmanifest,sw.js}`、`desktop/capsule.go` 及对应单测/E2E（`scenes-navigation.test.ts`、`w8-automation-kernel-ui.test.tsx`、`mobile-tabs.test.ts`、`mobile-companion-pwa.test.tsx`、`system-guide-polish-g.test.tsx`、`work-and-assets-polish.test.tsx`、`side-pane.test.tsx`、`lares-ia.spec.ts`、`w6-live-fullstack.spec.ts`、`desktop/capsule_test.go`）。
- **验证门禁**：文档变更须通过 `node scripts/check-docs.mjs`；代码与路由变更须按 Wave 15A / 15B 分波次通过 `bun run verify`（含 `CGO_ENABLED=0 go test -count=1 ./...`，严禁 `-race`）并产出 `status: "passed"` 的 `temp/integration-test-runs/<run-id>/summary.json`。
