status: frozen
owner: agent/lares
updated: 2026-12-07
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# ADR 0010：Web vNext 目录树壳层、双槽固定画布与混合蜂群架构

## 背景与真源边界

在 `origin/develop@2142dfd` 基线上，[ADR 0009](./0009-ia-5-plus-1-convergence.md) 已完成主导航 `5+1` 路由收口与 `/fleet` 双产品解耦，但 Web 表现层仍叠加多代遗留壳层、多套并存窗格引擎与重型静态依赖，导致结构臃肿、Bots 能力与编队心智被埋没、端到端交互响应受制于全量快照重拉：

1. **多层竞态壳层与双侧栏割裂**：`apps/web/src/app-shell/AppShell.tsx` 同时挂载主侧栏、`desktop-tab-strip`、悬浮窗宿主 `FloatHost`（`apps/web/src/app-shell/floats/FloatHost.tsx`）、侧边抽屉与 `GameMomentsProvider`；`/bots` 与 `/teams` 内部又嵌套第二层 `SessionSidebar`（`apps/web/src/pages/bots/SessionSidebar.tsx`）与多窗格引擎 `FreeformPaneEngine`（`apps/web/src/components/panes/FreeformPaneEngine.tsx`）/`WorkbenchPaneManager`/`AdaptivePaneDeck`。
2. **蜂群全局态势割裂**：`server/src/teams/swarm-board.ts` 已实现 `GET /v1/teams/:ref/swarm-view` 与 `POST /v1/teams/:ref/swarm-board/post`，`server/src/teams/run-graph.ts` 与 `group-thread.ts` 已提供 DAG 调度、群组编排与裁决熔断，但 `server/src/steward/service.ts` 仅向单个 Steward Bot 注入全局事实、SwarmBoard `@mention` 无主动唤醒监听，且 `@pa/api-client` 尚未封装蜂群通道。
3. **重型非核心视觉债与冷启动退化**：仓内残留 3D/2.5D `OfficeScene.tsx` / `iso-scene.ts`（引入 `three`）、`EChart.tsx`（引入 `echarts`）、`pages/library/{photos,spatial}`、无顶级路由的 `components/tasks/*`、以及 `game/GameMoments.tsx` 与 `sound/` 音效层；全局单一大 Context（`WorkbenchContext.tsx`）与全量快照刷新放大了首屏与流式输出卡顿。

因此，本 ADR 确立 Web vNext 重构的正式架构边界：

- **对 [ADR 0009](./0009-ia-5-plus-1-convergence.md) 作出正式局部修订**：调整 Web 端默认落点为 `/bots`，升级壳层形态为单一 256px 目录树侧栏 + 双槽固定画布，并统一自动化查询参数为 `/agents?mode=automation`；同时**完整保留** ADR 0009 锁定的 `5+1` 顶级槽位集合、`/inbox` 作为顶级槽位 #1（`nav-inbox`）、`desktop/capsule.go` 默认 `"/inbox"`、移动端 `4+1` 底栏、`fleet` 的 `rail: 'none'` 边界及 Wave 18 外部书签兼容重定向。
- **完整保留既有硬不变量与上游 ADR**：[ADR 0001](./0001-ia-single-source.md)（L1–L3 合屏语义）、[ADR 0002](./0002-accent-color.md)（`#0A84FF` 唯一强调色）、[ADR 0005](./0005-agent-team-ux.md)（按 `role` 分组、未知只对账、TUI 仅作抽屉逃生口）与 `AGENTS.md` #1–#8 硬约束。
- **设计系统冻结边界**：Web vNext 演进期间，`packages/tokens/`、`packages/ui-kit/`、`apps/web/src/styles/tailwind.css` 与 `docs/client/design-system.md` 保持冻结，不作跨会话并发修改；新页面通过停止引用已退场样式类并遵守门禁测试实现视觉收敛。

## 决策

### 1. 正式修订 ADR 0009：Web 默认落点 `/ -> /bots` 与跨端路由保持

1. **Web 端默认入口与回落**：`apps/web/src/App.tsx` 的根索引路由 `/`（及未知路径回落 `*`）由 `/inbox` 正式修订为 `/bots`，首屏呈现 **Living Bot & Swarm Capability Deck**（以实时控制面数据驱动的 Bot 能力卡片墙与蜂群脉搏，杜绝伪造指标或离线假数据）。
2. **高优先人类决策不丢失**：当全局待处理人类决策计数 `needsYou > 0` 时，`/bots` 顶部自动展示 **Human Decisions Strip**（汇总待审批、记忆提案与待对账项并支持直达处理），确保以 Bots 为首屏时仍维持零遗漏分诊。
3. **跨端与槽位不变量保持不变**：
   - `/inbox` 仍为目录树顶级槽位 #1（`data-testid="nav-inbox"`），承载全渠道收件箱、T3 分诊队列与常驻授权台账；
   - `desktop/capsule.go`（`sanitizeCapsuleRoute`）默认路由保持 `"/inbox"` 不变，`desktop/capsule_test.go` 契约不受影响；
   - PWA `manifest.webmanifest` / `sw.js`、规范路由（`/inbox`、`/bots`、`/bots/bot/:ref`、`/bots/bot/:ref/profile`、`/bots/manage`、`/teams`、`/teams/:ref`、`/agents`、`/connectors`、`/assets`、`/stats`、`/system`、`/fleet`、`/p/*`）与 Wave 18 外部书签兼容别名（`workbench`/`dispatch`/`today` -> `/inbox`、`automation` -> `/agents?mode=automation`、`runs/:ref` -> `/agents?run=:ref`、`library` -> `/assets`、`settings` -> `/system`）全部保留；
   - 正式对齐代码实证参数：自动化子视图规范深链统一为 `/agents?mode=automation`（修正 ADR 0009 正文旧写 `/agents?view=automation` 的口径漂移）。
4. **移动端 390px 延续 `4+1` 合同**：`apps/web/src/app-shell/mobile-tabs.ts` 继续锁定 `PRIMARY_TAB_KEYS = ['inbox', 'bots', 'agents', 'assets']` + 折叠抽屉，顶栏面包屑唤起单手目录树 `BottomSheet`，保留 `MobileApprovalSheet` 与离线发件箱，移动端 `/fleet` 保持严格只读。

### 2. 单一 256px 目录树侧栏 + 双槽固定画布（2-Slot Fixed Split Canvas）

1. **单一 256px 目录树侧栏（`DirectoryTreeSidebar`）**：
   - 桌面端固定为单层 256px 可折叠目录树（`<= 1099px` 自动收折为 52px 图标轨，390px 移动端转为 `BottomSheet`）；**永久禁止在 `/bots` 或 `/teams` 内再挂第二套内嵌侧栏**。
   - **严格 `data-testid` 分层卫生**：
     - 顶级 `5+1` 导航分支锁定既有 `nav-*` 契约：`nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`，确保 `lares-ia.spec.ts` 等顶层导航断言结构纯净；
     - 所有目录树嵌套子节点（活跃 Swarms 及其按 ADR 0005 `role` 分组的成员、独立 Bots 列表、自动化/知识子视图，以及位于底部分割线之下且保持 `rail: 'none'` 的 Fleet 宿主机叶节点）统一使用 `data-testid="tree-*"`。
   - 顶部精简为单行 36px `TopHeader`（保留 `data-testid="hud-top-bar"`），承载返回/前进、树路径面包屑、同步/对账状态、快捷唤起（`⌘J`）与主题/设备锁切换，并配合 `⌘K` 命令面板。
2. **双槽固定画布（`TwoSlotStage`）与旧窗格引擎退场**：
   - 全站主工作区严格锁定为 **2 槽固定分栏**：主画布（Main Canvas）+ 至多 1 个可折叠右侧上下文抽屉槽位（承载 Bot 能力档案、Swarm 黑板、只读产物/Diff 预览或 `/fleet` 懒加载终端抽屉逃生口）。
   - **正式退场并移除以下多代重叠壳层与窗格引擎**：`FreeformPaneEngine`、`WorkbenchPaneManager`、`AdaptivePaneDeck`、`AnchoredChatWorkbench`、`FloatingPaneLayer`、`FloatHost`（`apps/web/src/app-shell/floats/*`）、`desktop-tab-strip`、`RightQuickCapsule`、`PinnedPaneHost`、`SidePane`、`SessionSidebar` 双侧栏与 `DesktopSheetsHost`。
3. **卡片式交互与性能底座约束**：
   - Bot 能力卡严格由控制面真实字段驱动（零伪造迷你图），每张卡片/行最多 1 个主操作按钮（满足 `apps/web/scripts/check-primary-actions.mjs`），卡片间拖拽委派复用原生 HTML5 `apps/web/src/lib/bot-dnd.ts`（禁止引入 `dnd-kit`）；代码/产物保持只读审阅与本地 IDE 拉起（遵守 `AGENTS.md` #2）。
   - 前端状态管理以原生 `useSyncExternalStore` 细粒度选择器 store 取代单体 `WorkbenchContext.tsx`（禁止引入 Redux / TanStack），统一复用单条常驻控制面 SSE（`/v1/ui/events`），配合增量事件 patch（`packages/client-core` 保持 100% DOM-free）与 `GET /v1/ui/snapshot` 可选 `?sections=` / Weak ETag / `gzip` 演进优化（不带 `?sections=` 保持全量 19 集合向后兼容；未加载切片保持 `undefined` 而非 `[]`，满足 `AGENTS.md` #6 Fail-Closed）。

### 3. 混合蜂群架构（Hybrid Bee-Swarm Architecture）

在既有 `TeamRunGraph`、`DelegationPacket`、`SwarmView`（`GET /v1/teams/:ref/swarm-view`）、`SwarmBoard`（`POST /v1/teams/:ref/swarm-board/post`）与 `GroupThread` 裁决机制之上，以纯增量、零破坏契约方式建立「**全蜂群只读态势脉搏 + Commander 统一调度器 + 受控黑板唤醒**」混合模型：

1. **全局态势脉搏 `GET /v1/swarm/situational-brief`（`assistant.swarm_situational_brief.v1`）**：
   - 只读聚合投影，支持 Weak ETag，默认预算控制在 **`<= 1–2K tokens`**（另提供 `?compact=1` `<= 400 tokens` 紧凑档位适配小上下文模型），字段涵盖：活跃目标与 DAG 摘要、活跃编队及按角色分组的成员状态灯、每支活跃编队最近 5 条 `#seq` 黑板消息、待处理人类决策闸门（审批、`/memory approval` 提案、群组裁决、未知态对账）、共享 `lares://asset/...` URI 与移交提案、以及预算余量。
   - **严格访问控制与脱敏**：强制执行工作空间 ACL（`canReadMemory` / `allowed_asset_uris` 过滤）与设备锁定态脱敏（`device_locked` / `423 Locked` Fail-Closed）。
   - **自动注入与隔离边界**：在 `StewardService.executeReply` 中自动向**任意加入 `>= 1` 个活跃 Team 的非隐私（non-incognito）Bot** 注入只读 `SwarmSituationalBrief`，并暴露 Tier-0 只读原生工具 `swarm_situational_brief`；对 **`incognito` 隐私会话**与**叶子节点隔离型 `DelegationPacket` 子代理**严格关闭注入，防止越权记忆与全量历史泄漏。
2. **Commander 统一调度与人类决策闸门**：
   - Commander（`AgentTeam` 的 `lead_bot_ref`，通过增量字段 `group_ref?: string` 桥接群组编排与裁决）统一负责跨 Bot `TeamRunGraph`（`bot_llm | byoa_acp | herdr_terminal`）拆解、派发、并发与四级预算仲裁（`workspace | team | bot | run`）以及 T1/T2 人类决策闸门。
   - 保持既有安全与状态不变量：`StandingGrants` 永久白名单仅允许顶层人类写入（非人类或 `caller_depth > 0` 返回 `403 top_level_only_violation`）；`unknown`/`stale`/`lost` 执行态仅允许只读 `Reconcile`（遵循 ADR 0005）；`Goal` 完成必须具备显式 `CompletionEvidence`（遵循 `AGENTS.md` #6）。
3. **黑板 `@mention` 受控唤醒（`wake_mentions`）四重护栏**：
   - `POST /v1/teams/:ref/swarm-board/post` 新增向后兼容可选字段 `wake_mentions?: boolean`（默认 `false`，保持存量被动广播语义不变）。
   - 当 `wake_mentions: true` 时，服务端在入队唤醒被 `@mention` 的编队 Bot 前**必须全部通过以下四重护栏**：
     1. **幂等键校验**：强制要求 `Idempotency-Key`（重复回放或参数冲突返回 `409`）；
     2. **设备锁门禁**：锁机状态一律 Fail-Closed 返回 `423 Locked`；
     3. **自动回合熔断**：遵守 `max_auto_turns` 熔断阈值，触达上限后转入 `suspended_for_ruling` 交回人类裁决；
     4. **四级预算预检**：通过 `workspace | team | bot | run` 预算预留预检后方可入队，未知预算态不归零、不盲目重试。
4. **客户端契约闭环**：在 `@pa/api-client` 新增 `SwarmTransport`（配合 `@pa/api-mocks` 仅测试/mock 路径）统一封装 `swarm-view`、`swarm-board/post`、`teams/executions/:run(/reconcile)?` 与 `swarm/situational-brief`，且 `packages/contracts` 与 `packages/client-core` 严格保持 DOM-free。

### 4. Clean-Slate 删减政策与覆盖率替代合同

为消除历史多代堆积并达成 `apps/web/src` 65%–75% 净减负与冷启动体积骤降，执行明确的 Clean-Slate 删除与等位覆盖替代策略：

| 类别 | 正式退场 / 删除范围 | 保留 / 等位替代合同 |
|---|---|---|
| **3D / 2.5D 与重型图表** | `pages/audit/OfficeScene.tsx`、`lib/iso-scene.ts`、`components/charts/EChart.tsx`、`ModelTurntable.tsx`；移除依赖 `three`、`@types/three`、`echarts` 及零引用死依赖 `postprocessing`、`zustand`；清理 `vite.config.ts` 对应 manual chunks | 使用 `@pa/ui-kit` 轻量 SVG 图表；通过 `node scripts/third-party-notices.mjs --check` 与 `node scripts/check-bundle-budget.mjs` |
| **旧版多媒体 / 空间画廊** | `pages/library/photos/*`、`pages/library/spatial/*`（含 `spatial-layout.worker`）、`pages/library/v2/*` 存根、`preview-slots/*`、`AssetsBrowser`/`AssetHubPanel`/`AssetResults` | 保留 `lares.asset_registry.v1` 注册表、8 类 `lares://asset/...` URI 契约与 `MemoryGovernancePanel` 记忆治理 |
| **孤立任务克隆与游戏化外壳** | `components/tasks/*`（无顶级路由的独立甘特/日历克隆）、`game/GameMoments.tsx`、`sound/`、`pages/guide/` 及 `public/guide/*.png` 静态大资源 | 任务执行与自动化统一归口 `/agents`（含 `?mode=lanes` 与 `?mode=automation`）及 Bot/Swarm 卡片流 |
| **旧窗格、浮窗与死代码** | `components/panes/*`、`app-shell/floats/*`、`SessionSidebar`、多余 `app-shell` 壳层（`Hotbar`/`QuickBoard`/`FixedNoticeBar`/`RightQuickCapsule`/`PinnedPaneHost`/`SidePane`/`SpaceSwitcher` 等）、legacy `components/{bots,ade,kernel,plans,dialogs,market,team,composer-toolbar,composer-queue,voice,media,onboarding,stats,schedule,sheets}/*` 及已确认不可达死文件 | **强制保留核心基础设施**：`main.tsx`、`auth/*`、`workbench-transport`/`office-api`/`incognito`、`pages/plugin-pages/*`、`components/diff/*`、`components/mobile/*`、`ApprovalPreviewModal.tsx`、`useComposerSession.ts`、`lib/bot-dnd.ts`、`features/proactive/*` 活核、`TriageIntakeStrip`/`StandingGrantsPanel`，以及 `/fleet` 核心（含 `AGENTS.md` #2 豁免的按需懒加载 `@xterm/xterm` 与 `TerminalView.tsx` 栅格逃生口） |
| **退场 E2E 安全/压测覆盖替代** | 随 `FloatHost` 退场移除 `apps/web/tests/e2e/web-float.spec.ts`；随 `#/stats?tab=office` 退场移除 `apps/web/tests/e2e/village-fallback.spec.ts` | **禁止静默丢失覆盖**：① 用覆盖 `/fleet` `ServicePreviewPane` / 产物预览 `sandbox` 与 null-origin 隔离的新 E2E 替代 `web-float.spec.ts`（守护 `AGENTS.md` #4）；② 用 **Bot Capability Deck 30-Bot（`base_stress_30`）在 `1440 / 768 / 390` 视口无溢出压测 E2E** 替代 `village-fallback.spec.ts`；③ 其余与旧壳耦合的 E2E（`lares-ia`、`lares-daily-v4`、`bots-v4-contract`、`ecosystem-jobs`、`bots-persona-market`、`channels`、`proactive-governance`）同步重锚至目录树与卡片视图 |

## 考虑过的方案

- **采用：Web `/` 默认落点切至 `/bots`（配顶部自动出现的 Human Decisions Strip）+ 保留 `/inbox` 为顶级槽位 #1 与桌面胶囊默认 `/inbox`。** 兼顾「打开 Web 即见活体数字员工与蜂群能力」的核心产品心智与「待拍板零遗漏 + 桌面快速分诊不回归」的工程兼容。
- **拒绝：继续保留 Web `/` 落点在 `/inbox`。** 将 Bots 与 Swarms 藏于二级入口，难以直观展现多 Bot 技能、通道绑定、预算与蜂群协作能力。
- **采用：单一 256px 目录树 + 双槽固定画布。** 根治双侧栏与多代窗格引擎互殴，显著降低状态复杂度与首屏负载，同时保留抽屉式上下文检视与 `/fleet` PTY 逃生口。
- **拒绝：继续保留自由分屏（`FreeformPaneEngine`）或浮窗（`FloatHost`）。** 维护成本高、移动端不可用，且已被实证为前端代码膨胀与渲染抖动主因。
- **采用：混合蜂群（`<= 1–2K tokens` ACL/锁机脱敏只读脉搏 + Commander 调度 + `wake_mentions` 四重护栏）。** 让每个编队成员具备全局态势感知，同时以 Commander 统一仲裁 DAG、预算与人类审批，避免无序多 Agent 死循环或隐私泄漏。
- **拒绝：全量历史广播给所有 Bot 或允许无护栏自动互相唤醒。** 会造成上下文爆炸、破坏 `DelegationPacket` / `canReadMemory` 隔离，并引发失控循环与预算穿透。

## 演进、兼容与回滚策略

1. **分波次演进与向后兼容**：
   - 后端与共享契约增量（`GET /v1/swarm/situational-brief`、`wake_mentions` 默认 `false`、`AgentTeamItem.group_ref?`、`GET /v1/ui/snapshot?sections=` 可选切片）全部采用**纯增量、向后兼容演进**，不破坏 CLI、MCP、移动端或存量消费者；
   - 前端按波次切换（基础契约与蜂群底座 -> 删减与目录树壳层 -> 卡片工作台与蜂群指挥室 -> 覆盖替代与文档同步），每波提交保持受控写域与绿色门禁。
2. **回滚边界**：
   - 本决策不涉及数据库破坏性迁移；若默认落点 `/bots` 引发高优先级入口回归，可在单次提交内将 `App.tsx` 根 `<Navigate>` 切回 `/inbox` 并同步 `lares-ia.spec.ts`；
   - `wake_mentions` 默认关闭，若蜂群自动唤醒出现异常，可在调用侧关闭 `wake_mentions` 或调低 `max_auto_turns` 立即退回被动黑板模式，无需回滚服务端数据结构。

## 影响与验收门禁

- **主要影响范围**：
  - 文档与规范：`docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md`、`docs/adr/0009-ia-5-plus-1-convergence.md`、`docs/README.md`；
  - 后端与共享包：`packages/contracts/`、`packages/client-core/`、`packages/api-client/`、`packages/api-mocks/`、`server/src/{teams,steward,runtime,http,workbench,events}/`；
  - Web 前端与验证脚本：`apps/web/src/`（`styles/tailwind.css` 冻结除外）、`apps/web/package.json`、`apps/web/vite.config.ts`、`apps/web/tests/`、`scripts/check-bundle-budget.mjs`、`scripts/run-verification.mjs`。
- **必须通过的门禁（严禁运行 `go test -race`）**：
  - 文档索引与头校验：`node scripts/check-docs.mjs`；
  - 样式、主操作、沙箱、UI 债与依赖合规：`node scripts/check-ui-selectors.mjs`、`node apps/web/scripts/check-primary-actions.mjs`、`node apps/web/scripts/check-iframe-sandbox.mjs`、`bun run --cwd apps/web check:ui-debt`、`node scripts/check-bundle-budget.mjs`、`node scripts/third-party-notices.mjs --check`；
  - 冻结设计系统保护：`apps/web/tests/unit/tokens.test.ts` 与 `packages/ui-kit/src/design-system.test.tsx`（含 `app-shell/` 中每处 `transition-*` 同行配套 `motion-reduce:`）；
  - 全量验证与集成证据：合并前须通过 `bun run verify` 并在 `temp/integration-test-runs/<run-id>/summary.json` 产出 `status: "passed"`。
