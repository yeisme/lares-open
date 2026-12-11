status: draft
owner: agent/lares
updated: 2026-12-03
openspec: —

# Lares 与 Herdr 生产级演进总控方案与可追溯性主索引

> **文档定位**：本文为 `agent/lares`（基线 `develop@d3cc933`）面向正式生产使用目标的 **R1–R4 架构与产品设计总纲**，统合 R1 实时市场调研、R1 双产品独立与显式桥接架构、R2 核心半成品模块收敛规范以及 R3 全仓冗余清理与分期实施路线图。
> **严格边界**：本轮仅交付调研报告与架构/产品设计规划，**零业务源码改动**；所有设计结论均以仓内实证代码路径、符号引用、本机 `herdr 0.9.5`（Protocol 22）实测及 `2026-12-03` 实时联网竞品调研为据，并严格满足 `/Users/yeisme/workspace/lares/AGENTS.md` 全部硬性不变量。

---

## 1. 执行摘要与战略裁决（结论先行）

基于对 **OpenClaw、Cindy、Hermes、Orca、T3（T3 Chat & T3 Code）、Claude Desktop、Linear、Raycast** 八大标杆产品的实时横向对标，以及对 `/Users/yeisme/workspace/lares` 全仓（Web、Server、Node、Packages、Desktop、Mobile）与本机 `herdr 0.9.5` 的实证审计，本总控方案确立以下四项不可逆的顶层架构裁决：

1. **双产品正交解耦与单通道显式桥接（R1）**：
   - **Lares** 定位为**通用 Agent Team 与 Agent Bots 控制面及协作平台（Control Plane & Collaboration OS）**，必须在**无 Herdr 守护进程、无 `lares-node`、无 Git 仓库**的纯云端或桌面本地 PGlite 环境下 100% 独立闭环。
   - **Herdr（`0.9.5+`）** 定位为**独立终端 / Git Worktree / CLI Harness 宿主执行层（Terminal / Worktree / Host Execution Layer）**，独立拥有 `workspace -> tab -> pane` 拓扑、`worktree` 生命周期、24 类 CLI Agent 启停与 `herdr machine` 远程连接，不依赖 Lares 独立运行。
   - **唯一合法桥接通道**：两者协同仅经由 **`Lares ControlPlane -> FleetHub -> lares-node (lares.node.v1 stdio NDJSON, 零监听端口) -> Herdr Adapter (可选)`**。下线 `server/src/main.ts:60` 的 `SocketHerdrCoreClient` 与 `:175-177` 的 `HerdrWorkspaceSync` 直连旁路，启用并持久化 `FleetHerdrCoreClient`；修正 `node/internal/herdr/attach_unix.go:153` 为 `herdr agent attach <TARGET>`，并显式区分 `pane.resize`（方向比例）与 `pty_mode=raw`（精确 `cols × rows`）；将 `ReceiptGate` 从强制 Git `WorktreeLease` 泛化为多态 `ExecutionLease` + `VerificationStrategy`，将 `TEAM_PLAYBOOKS` 与 `from-playbook.ts` 从固定 4 席位研发角色解放为通用能力路由。

2. **核心半成品模块收敛与组件解耦（R2）**：
   - **资产管理（`apps/web/src/pages/library/`）**：P0/P1 立即修复 `AssetsBrowser.tsx` 与 `LibraryTopBar.tsx` 重复 `data-testid` 碰撞、`ViewPopover.tsx` 内联非浮层与排序失效、`LibrarySidebar` 未响应 `treeCollapsed`、内存态 `localFavorites`、1000 条全量 `useAssetData` 及 `useSpatialAssets.ts:84` 空壳卡片；中长期建立 **`lares.asset_registry.v1`** 统一资产注册表（收敛 Artifacts / Workspace Files / Skills / Memory / PromptApps / Blueprints / Bot Presets / Context Packs），补齐 `draft | active | deprecated | archived` 生命周期、不可变 `AssetVersionSnapshot`、Team/Bot ACL 与 Hermes 式 **`/memory approval`** 写入闸门，并退场/外置偏离核心生产力的 `photos/` 与重型 `spatial/` 布局引擎。
   - **Agent 输入框与悬浮 Agent（`PromptComposer`、`ThreadComposer`、`CenteredAgentBar`）**：收口为三层共享架构——**L1 `@pa/ui-kit` `PromptComposer`**（受控文本与命令式 `PromptComposerHandle` 消灭 `HTMLTextAreaElement.prototype.value` Hack，新增 `elicitationSlot` 与 `layoutVariant="full" | "compact" | "floating"`）-> **L2 共享 `useComposerSession` 引擎**（统一斜杠命令注册表且严格禁止未匹配 `/xxx` 穿透发成纯聊天、共享 `<ConfirmDialog>` 二次确认、`unknown -> runReconcile`、结构化 `PageContextChip`、`lares://asset/<ref>` 解析芯片、统一运行时配置）-> **L3 轻薄外壳**（`ThreadComposer` 移除 `dense` 死分支并修复 `ComposerToolbar.picker` 恢复 `/attach`、`CenteredAgentBar` 废弃原生 `<textarea>`、P0 正式下线 `GlobalBotDock.tsx`，P1 下线旧 `ui-kit/src/bots.tsx` `Composer`；鉴于 `EngineModelConfigPopover.tsx:314-525` 在 `!isMock` 下已维持 Fail-Closed 并将 `MOCK_PI_CONFIG`/`MOCK_ACP_ITEMS`/`MOCK_JEV_POLICY` 严格门控于 `if (isMock)`，其内联 `MOCK_*` 剥离与 `/v1/runtimes/*`、`/v1/kernel/jev-policy` 裸 `fetch` 迁移统一在 P1 随 `packages/api-client/src/runtime-config-api.ts` + `packages/api-mocks/src/runtime-config-mock.ts`（`MockRuntimeConfigTransport`）及 `RuntimeModelPicker` 分层合并一并完成，避免 P0 引发 `w11`/`w12` `?mode=mock` 回归）。
   - **连接器契约与 Mock 预设矩阵（`packages/api-mocks/`）**：将 3 套割裂的连接器/渠道契约统一为 **`lares.connector.v2`**（`packages/contracts/src/connectors-v2.ts`，10 个规范健康状态、结构化诊断码与修复动作），修复 `server/src/channels/connector-routes.ts:61` 混拼数组事故；P0 立即拆除 `ConnectorsPage.tsx:123-158` 违背 Fail-Closed 的 `defaultCatalogRecords()` 预填充与静默 `.catch(() => undefined)`（基于现有 `fetch` 渲染 `<ErrorState>` 并同步更新单测），P1 在 `packages/api-mocks/src/connectors-mock.ts` 落地覆盖 **9 大核心预设场景 + `connector_matrix` 组合场景** 的 `MockConnectorsTransport` 并完成 `ConnectorsTransport` 迁移；全仓统一通过 `isMockRequested` / `isMockModeEnabled` 判定 `?mode=mock`，规范默认场景 ID 统一指定为 **`'agent_team_ops'`**（替换 `'acp_team_showcase'` 并统一 `'normal'`），非 `?mode=mock` 下严格 Fail-Closed。

3. **全仓冗余清理与通用 Agent Team / Bots 短板补齐（R3）**：
   - **5+1 信息架构收敛（P1 新 IA 决议）**：遵循 `ADR 0001`（Workbench L1–L3 合屏唯一真源 `docs/design/workbench-ia.md`）与 `ADR 0005`（按 `role` 分组、未知只对账、TUI 逃生口），并以 P1 OpenSpec / 新增 **`ADR 0009`** 取代 `docs/architecture/one-person-company-architecture.md:151-162` 的早期 5+1 列表，将 `scenes.ts` 6+1 主项收敛为 `inbox / bots / agents(含 automation) / connectors / assets` + `system`（`/fleet` 仅作节点上下文视图，`XtermTerminalView` 保持抽屉/透传逃生口），修复 `mobile-tabs.ts`、`ShellSidebar.tsx`、`GuidePage.tsx`、`PageHost.tsx`、`BotProfilePage.tsx` 与 `desktop/capsule.go` 中遗留的 `/workbench`、`/dispatch`、`/market`、`/media` 断链引用；物理清理 `packages/bff-client/`、`components/apparatus/`、`GlobalBotDock.tsx` 与未挂载 `proactive/components/`（24 文件）重复外壳；合并 `todo/` 与 `tasks/`。
   - **服务端收敛与 8 大生产短板补齐**：将 3 套 Team 模型合并为 `AgentTeam` + `GroupThread`、4 套调度循环合并为 `TriggerDispatcher`（含 Zero-LLM `no_agent` 脚本模式与 DLQ）、3 套连接器/渠道栈合并为 `ChannelGateway` + `ConnectorRegistry`、提升 `RunCheckpointStore` 为非 Git 通用 Run 唯一恢复底座、模块化拆分 7,837 行 `core.ts`；补齐 **Workspace RBAC + Standing-Grant 授权账本（`top_level_only`）**、**Triage Intake 准入闸门**、**DAG 委派 + 上下文隔离 + 5s ACK / 10s Heartbeat SLA**、**Pre-Flight 预算预扣 + 多 Provider 配额 + 哈希链审计导出** 以及 **PWA + Capacitor 统一移动端伴侣壳**；将漫剧/商业化（`commerce/`、`media/`、`scenarios/`）与研发专属扩展（`worktree`、`gitx`、`GitDiffPane`）在 P4 外置为可选扩展。

4. **分期实施路线图与强证据门禁（P0–P4）**：
   - 按 **`P0（安全止血与 Fail-Closed 修复） -> P1（Lares/Herdr 执行解耦与 R2 前端收敛） -> P2（服务端控制面收敛与非 Git RunKernel 泛化） -> P3（RBAC/预算/DAG/记忆审批治理补齐） -> P4（生产移动壳与垂直/研发扩展隔离）`** 推进；每阶段均须通过 `LARES_WRITE_SCOPE`、`.githooks/pre-commit`、`node scripts/check-docs.mjs`、`node scripts/check-ui-selectors.mjs` 及 `bun run verify` 产出的脱敏 **`temp/integration-test-runs/<run-id>/summary.json`（`status: "passed"`）**。

---

## 2. 交付文档套件导航与规范术语台账

### 2.1 五件套文档导航总表

| 序号 | 交付文档路径 | 责任范围（R1–R4） | 核心内容与关键章节 | 何时更新 |
|---|---|---|---|---|
| 1 | [`docs/design/lares-herdr-market-research-2026.md`](./lares-herdr-market-research-2026.md) | **R1（市场调研与对标）** | §1 执行摘要；§2 八大竞品（OpenClaw/Cindy/Hermes/Orca/T3/Claude Desktop/Linear/Raycast）`2026-12-03` 实证调研；§3 10 维双矩阵对比；§4 对 R1/R2/R3 的设计输入；§5 `AGENTS.md` 合规声明。 | 竞品基线、对标矩阵或外部演进输入更新时 |
| 2 | [`docs/architecture/lares-herdr-dual-product-architecture.md`](../architecture/lares-herdr-dual-product-architecture.md) | **R1（双产品独立与桥接架构）** | §1 `herdr.sock` 三路分裂与协议失配实证；§2 Lares 独立产品与九大对象闭环；§3 Herdr `0.9.5+` 独立产品与闭环；§4 单通道桥接契约、`5s/10s SLA`、`top_level_only`、Outbox 对账与 4 场景独立降级；§5 `AGENTS.md` 合规矩阵；§6 演进收口要点。 | 双产品职责边界、桥接契约或 `lares-node`/Herdr 协议对齐改变时 |
| 3 | [`docs/design/lares-r2-core-modules-redesign.md`](./lares-r2-core-modules-redesign.md) | **R2（核心半成品模块改造）** | §1 `library/` 缺陷取证、`lares.asset_registry.v1`、生命周期与 `/memory approval`、5 分区 IA 与迁移步序；§2 四套输入冲突取证、`PromptComposer` + `useComposerSession` + `ThreadComposer`/`CenteredAgentBar` 三层解耦；§3 三套连接器契约取证、`lares.connector.v2`、9 态 Mock 矩阵与 Fail-Closed 红线；§4 `AGENTS.md` 核查。 | 资产模型、输入栏组件分层、连接器预设矩阵或 Mock 门禁规则改变时 |
| 4 | [`docs/architecture/lares-cleanup-and-production-roadmap.md`](../architecture/lares-cleanup-and-production-roadmap.md) | **R3（全仓清理与分期路线图）** | §0 执行摘要；Part 1 全仓（IA/Web/Mobile/Packages/Server/Node/Desktop/Skills）`保留/合并/降级/下线` 决策矩阵；Part 2 8 项通用 Agent 生产短板目标设计；Part 3 P0–P4 分期写域、依赖顺序与客观验收门禁；附录通用证据规范。 | 全仓清理裁决、生产短板设计或 P0–P4 里程碑与门禁改变时 |
| 5 | [`docs/design/lares-herdr-architecture-master-plan.md`](./lares-herdr-architecture-master-plan.md) | **R1–R4（总控综合、一致性对账与追溯）** | 本文档：§1 战略裁决；§2 五件套导航、规范术语台账与跨文档一致性裁决；§3 R1–R4 与全量验收条目的逐项追溯矩阵；§4 `AGENTS.md` 8 项硬不变量合规核验声明。 | 任意子文档核心契约、规范术语或门禁基线发生跨文档调整时 |

### 2.2 规范契约与核心术语台账（Canonical Terminology Ledger）

| 规范标识符 / 术语 | 所属归宿路径 / 定义位置 | 权威职责边界（Single Source of Truth） |
|---|---|---|
| **`lares.node.v1`** | `node/internal/proto/`、`docs/fleet/contract.md` | `FleetHub` 与静态 Go 二进制 `lares-node`（`CGO_ENABLED=0`）之间的 stdio NDJSON 线协议（最大帧 4 MiB，零监听端口），承载可选 `Herdr Adapter`、Native PTY（`pty_mode=raw`）、遥测、安全只读文件与回环端口转发。 |
| **`lares.asset_registry.v1`** | `packages/contracts/src/asset-registry.ts`（目标新增） | 统一 Agent 资产治理头契约：覆盖 `artifact`、`workspace_file`、`skill`、`memory`、`prompt_app`、`blueprint`、`bot_preset`、`context_pack`（前缀 `cpk_`）八类资产，扩展 `ASSET_REF_RE = /^((?:art\|ast\|skl\|mem\|app\|tpl\|preset\|cpk)_[A-Za-z0-9_-]{3,80})$/`，提供 `draft\|active\|deprecated\|archived` 生命周期、不可变 `AssetVersionSnapshot`、Team/Bot `acl_grants`、`write_gate_required`（`/memory approval`）与 `lares://asset/<asset_ref>[@<version_id>][#anchor]` URI 解析。 |
| **`lares.connector.v2`** | `packages/contracts/src/connectors-v2.ts`（目标新增） | 统一收敛 `connectors-inbox.ts`、`runtime-todo.ts` 与 `channels.ts` 的唯一连接器契约：定义 10 态 `ConnectorHealthState`、13 种 `ConnectorErrorCode`、9 种 `ConnectorRemediationAction`、脱敏 `config_summary` 及 `GET /v1/connectors` 纯净返回体。 |
| **`ExecutionLease`** | `server/src/run-kernel/` | 泛化替代强绑定 Git 的 `WorktreeLease`，作为 `RunKernel` 执行隔离与资源锁抽象，统一涵盖非 Git 场景（`control_plane_memory`、`artifact_sandbox`、`connector_session`）与可选宿主/终端场景（`remote_pty`、`host_worktree`），并配合 5 类 `VerificationStrategy` 签发 `ExecutionReceipt`。 |
| **`AgentTeam`** | `server/src/teams/` + `GroupThread` | 收敛原 `teams/`、`social/` 与 `scenarios/` 的唯一多智能体组织脊柱：持有成员角色与能力标签、有向无环图（DAG）委派拓扑、深度/循环守卫、团队预算池及 `GroupThread` 结构化协作仪式。 |
| **`RunCheckpointStore`** | `server/src/run-kernel/checkpoint.ts` | 非 Git 通用 Run 的一等持久化断点存储底座（记录每轮 `messages_snapshot`、`tool_ledger`、`scratchpad`、`token_usage`、`guard_state`），支撑崩溃后 `resumeFromLatest()` 与任意步骤 `forkFromCheckpoint()`；Git `refs/pa/checkpoints/` 降级为 `host_worktree` 可选扩展钩子。 |
| **`ChannelGateway`** | `server/src/channels/` + `ConnectorRegistry` | 合并 `connectors.ts`、`connectors-office/` 与 `channels/` 的唯一双向渠道与连接器网关：提供 `channel_bindings` 路由、签名防重放交互审批卡片、可配置 DLP 脱敏策略（替代写死计数锁）、OAuth 自动刷新与 SSRF 出站代理。 |

### 2.3 跨文档一致性核查与微调裁决（Cross-Document Reconciliation）

对 Wave 2A 四份交付物全文交叉审校后，未发现战略方向或硬不变量矛盾；针对局部命名与枚举细度上的 7 处一致性对齐项，在不破坏原文档内容的前提下，由本总控文档确立以下**单一权威口径**：

| # | 跨文档微差位置 | 原四篇文档中的表述差异 | 本总控统一裁决口径 |
|---|---|---|---|
| **1** | **Mock 文件名、契约状态枚举与资产页签对齐** | R2 文档（`§3.2–3.3`）与 R3 文档（`§1.3`, `§2.3`, `§2.7`, `P1`）均已直接对齐 `packages/contracts/src/connectors-v2.ts`（`lares.connector.v2`）、`packages/api-mocks/src/connectors-mock.ts`（`MockConnectorsTransport`）及 `/assets?tab=knowledge&kind=memory`；仅 R1 市场调研摘要（`§4.3 #3`）使用面向阅读的语义简写（`normal`、`unauthorized`、`expired_token` 等）。 | **全套件以 `lares.connector.v2` 与 `connectors-mock.ts` 为唯一真源**：`MockConnectorsTransport` 在 P1 统一承载 `connectors-inbox` 端点；R1 调研简写逐项映射至 R2 §3.3.1 的规范 `?scenario=` ID（默认场景 `'agent_team_ops'`/`connector_ready`、`connector_unauthorized_401`、`connector_expired_token`、`connector_rate_limited_429`、`connector_config_missing`、`connector_degraded_partial`、`connector_timeout_unreachable`、`connector_reconcile_unknown`、`connector_empty_catalog` 及组合态 `connector_matrix`）。 |
| **2** | **`ExecutionLease` 与 `VerificationStrategy` 枚举并集** | R1 架构文档（`§2.3`）列出 `ExecutionLease` 4 种（`control_plane_memory`、`artifact_sandbox`、`connector_session`、`host_worktree`）与 `VerificationStrategy` 4 种；R3 文档（`Part 2 §2.5`）列出 `logical_lock`、`artifact_sandbox`、`remote_pty`、`git_worktree` 与 5 种策略（多出 `api_assertion`）。 | **取精确语义并集**：`ExecutionLease.kind` 规范枚举为 `'control_plane_memory' \| 'artifact_sandbox' \| 'connector_session' \| 'remote_pty' \| 'host_worktree'`（其中 `control_plane_memory` 承担非 Git 逻辑互斥锁 `logical_lock` 语义，`host_worktree` 对应原 `git_worktree`）；`VerificationStrategy` 规范为 **5 类**（`structured_output_schema`、`tool_receipt`、`api_assertion`、`human_attestation`、`worktree_command`）。 |
| **3** | **统一资产类型、`ASSET_REF_RE` 前缀与版本化 URI 语法** | R2 文档（`§1.3`）、R3 文档（`Part 2 §2.7`）与本总控统一收口 8 类 `UnifiedAssetKind` 与版本化 URI 语法。 | **全量 8 类与 `cpk_` 前缀统一**：`UnifiedAssetKind` 规范包含全部 **8 类**（`artifact`、`workspace_file`、`skill`、`memory`、`prompt_app`、`blueprint`、`bot_preset`、`context_pack`）；`context_pack` 分配规范前缀 **`cpk_`**，`ASSET_REF_RE` 统一为 **`/^((?:art\|ast\|skl\|mem\|app\|tpl\|preset\|cpk)_[A-Za-z0-9_-]{3,80})$/`**；URI 规范语法兼容 **`lares://asset/<asset_ref>[@<version_id>][#anchor]`**（缺省 `@<version_id>` 时默认解析当前 `active` 版本，保持向后兼容 `packages/contracts/src/asset-uri.ts`）。 |
| **4** | **`ConnectorCenter` vs `ConnectorRegistry`** | R1 架构文档（`§2.3`）使用 `ChannelGateway + ConnectorCenter`；R3 文档（`§1.4`）使用 `ChannelGateway + ConnectorRegistry`。 | **分层命名统一**：`/connectors` 界面与产品入口统称 **`ConnectorCenter`**，其下层服务端存储/探针/状态机引擎命名为 **`ConnectorRegistry`**（实现 `lares.connector.v2`），并与 **`ChannelGateway`** 协同。 |
| **5** | **触发引擎与 Triage 状态命名** | R1 架构文档称 `Unified Trigger Engine` 与 `pending_triage \| accepted \| snoozed \| declined \| duplicate`；R3 文档称 `TriggerDispatcher` 与 `untriaged -> accepted \| snoozed \| declined \| merged_duplicate`。 | **实现类与状态统一**：统一触发调度内核实现类名定为 **`TriggerDispatcher`**（具备 Zero-LLM `"no_agent"` 脚本模式）；`TriageIntake` 规范状态枚举定为 `pending_triage \| accepted \| snoozed \| declined \| duplicate`（UI 可映射展示为「待分诊 / 已接纳 / 延后 / 拒绝 / 重复合并」）。 |
| **6** | **`library/photos/` 与 `spatial/` 退场节奏** | R2 文档（`§1.4–1.5`）要求下线 `photos/` 与重型 `spatial/` 视图；R3 文档（`§1.2`, `P4`）将其归为 `降级` 并在 P4 隔离为可选画廊视图。 | **两阶段平滑落地**：**P1** 先将 `photos/` 与重型 `spatial/`（无限画布/WebWorker 瀑布流）从 `LibraryPage` 默认 Agent 资产主路径中屏蔽隔离，避免干扰 `AssetsBrowser` v1/v2 修复与统一注册表；**P4** 视最终扩展策略将其彻底移出主包或归档为独立可选媒体插件。 |
| **7** | **默认 `?mode=mock` 场景 ID 与 `5+1` IA 治理解耦** | 仓内 `packages/api-mocks/src/index.ts:56` 默认 `'acp_team_showcase'`，而 `WorkbenchContext.tsx:268` 默认 `'normal'`，`lares-ia.spec.ts:6` 使用 `'agent_team_ops'`；另 `ADR 0001` 仅定义 Workbench L1–L3 真源，未定义 `5+1`。 | **两项规范定锚**：① 全仓规范默认 `?mode=mock` 场景 ID 统一指定为 **`'agent_team_ops'`**（替换 `'acp_team_showcase'` 并统一 `'normal'`）；② 主侧栏收敛为 `inbox / bots / agents / connectors / assets + system` 确立为 P1 **新 IA 收敛决议**（提交 `openspec` 与新增 **`ADR 0009`**，取代 `one-person-company-architecture.md:151-162` 旧版 `5+1` 并更新 `scenes.ts`）。 |

---

## 3. 需求（R1–R4）与验收标准全量追溯矩阵

下表将 `ORIGINAL_REQUEST.md` 中的全部需求条线（`R1`–`R4`）与 8 项验收核对条目（Acceptance Criteria）逐一映射至五件套交付文档的精确文件路径与章节编号，确保 100% 覆盖且无任何遗漏。

### 3.1 核心需求（R1–R4）追溯表

| 需求编号 | 需求核心内容 | 覆盖文档与精确章节定位 | 关键交付与决策摘要 |
|---|---|---|---|
| **R1（市场调研）** | 实时联网调研 OpenClaw、Cindy、Hermes、Orca、T3、Claude Desktop、Linear、Raycast 8 大竞品，结合本地 `lares` 与本机 Herdr CLI | `docs/design/lares-herdr-market-research-2026.md` §1、§2.1–2.8、§3.1–3.2、§4.1–4.4 | 8 产品均附 `2026-12-03` 联网来源 URL/时间线与 10 维双矩阵，确立 Archetype A（Herdr）vs Archetype B/C/D（Lares）正交拆分逻辑。 |
| **R1（双产品独立与桥接）** | Lares 与 Herdr 各自独立定位/模型/用户旅程 + 显式桥接协议、状态同步与独立降级 | `docs/architecture/lares-herdr-dual-product-architecture.md` §1–§4 | 定义 Lares 九大无 Git/无 Herdr 控制面对象与 5 阶段独立旅程；Herdr `0.9.5+` 独立旅程；`FleetHub -> lares-node -> Herdr Adapter` 单通道、`ExecutionLeaseRequest`/`ExecutionAdapterDispatch`/`AgentSessionProjection`、5s/10s SLA、`attach_unix.go` 与 `Resize` 修复、4 场景降级矩阵。 |
| **R2.1（资产管理）** | `apps/web/src/pages/library/` 定位、生命周期、权限与跨场景复用及通用资产模型 | `docs/design/lares-r2-core-modules-redesign.md` §1.1–1.5 | 实证取证 10 项缺陷；定义 `lares.asset_registry.v1`、4 态生命周期 + `/memory approval`、不可变版本与 ACL、`LibraryPage` 域 A/B 分区及 Step 1–3 迁移顺序。 |
| **R2.2（输入栏与悬浮条）** | `ThreadComposer.tsx`、`PromptComposer.tsx` 与 `CenteredAgentBar.tsx` 冲突诊断与共享解耦 | `docs/design/lares-r2-core-modules-redesign.md` §2.1–2.5 | 取证 `dense` 死参数、`ComposerToolbar.picker` 丢失、`EngineModelConfigPopover` 双选择器冲突、DOM Hack、`CenteredAgentBar` `/plan` 泄露、`GlobalBotDock` 死组件；确立 L1/L2/L3 三层共享架构。 |
| **R2.3（连接器 Mock 与 Fail-Closed）** | `packages/api-mocks/` 完整连接器预设矩阵、状态判定规范与非 `?mode=mock` Fail-Closed | `docs/design/lares-r2-core-modules-redesign.md` §3.1–3.4 | 取证 3 套割裂契约、`/v1/connectors` 混拼、`ConnectorsPage.tsx` 假数据违约与 6 处碎片 `?mode=mock` 判定；定义 `lares.connector.v2`、9 大预设矩阵 + `connector_matrix` 与 5 条 Fail-Closed 红线。 |
| **R3（全仓清理与生产短板）** | 全仓保留/合并/降级/下线清单、通用 Agent Team/Bots 短板设计与分期路线图 | `docs/architecture/lares-cleanup-and-production-roadmap.md` §0、Part 1（§1.1–1.5）、Part 2（§2.1–2.8）、Part 3（P0–P4） | 覆盖 5+1 IA、Web/Mobile/Packages/Server/Node/Desktop/Skills 逐项裁决；8 大生产短板详细架构；P0–P4 阶段目标、写域、依赖顺序与 `summary.json` 门禁。 |
| **R4.1（不改动业务源码）** | 仅交付调研与设计规划文档，零业务源码修改 | 本文档 §4 + `git status` / `git diff` 实测证据 | 仅包含 `docs/` 下 5 份设计/架构文档与 `docs/README.md` 索引登记，仓库业务源码零修改。 |
| **R4.2（`AGENTS.md` 硬约束）** | 全部设计严格遵守 8 项 `AGENTS.md` 硬性不变量 | 4 份子文档合规专节 + 本文档 §4 全量核验表 | 全套文档零 `-race` 建议、零禁用重型壳引入、严守 `lares-node` 零端口、`check-ui-selectors.mjs`、Fail-Closed 与集成证据规范。 |

### 3.2 验收标准（Acceptance Criteria）逐项核对表

| 验收分类 | `ORIGINAL_REQUEST.md` 验收核对项 | 验证依据（文档路径 + 章节 + 核验事实） | 状态 |
|---|---|---|---|
| **调研与证据溯源** | 1. 市场调研覆盖全部 8 个指定对标产品，附可核验联网来源（URL/日期）及 Lares/Herdr 能力对照矩阵 | `docs/design/lares-herdr-market-research-2026.md` §2.1–2.8（全部标注 `2026-12-03` 检索核验日与官方 URL/GitHub 坐标）及 §3.1–3.2 10 维对照矩阵。 | ✅ 已对齐 |
| **调研与证据溯源** | 2. 全仓审计与模块缺陷/冲突/冗余结论均附真实文件路径、符号引用及本机 Herdr CLI 实测依据 | 四篇子文档均附精确仓内路径与行号（如 `server/src/main.ts:60`、`run-kernel/receipt-gate.ts:56-78`、`node/internal/herdr/attach_unix.go:153`、`AssetsBrowser.tsx:1069`、`ThreadComposer.tsx:687`、`ConnectorsPage.tsx:123`）及 `herdr 0.9.5` Protocol 22 / `herdr api schema --json` 实测。 | ✅ 已对齐 |
| **产品与架构设计完整性** | 3. 清晰定义 Lares 与 Herdr 各自独立使用的产品边界、对象模型、用户闭环，及联动显式协议、对账与降级，无循环依赖 | `docs/architecture/lares-herdr-dual-product-architecture.md` §2（Lares 独立）、§3（Herdr 独立）、§4.1–4.3（单向桥接契约、`Outbox + Receipt` 对账、4 场景双向独立降级）。 | ✅ 已对齐 |
| **产品与架构设计完整性** | 4. 对 `library/`、`ThreadComposer` + `PromptComposer`、`CenteredAgentBar` 给出可落地的目标职责、复用与冲突消解方案 | `docs/design/lares-r2-core-modules-redesign.md` §1（`lares.asset_registry.v1` + 5 分区 + Step 1–3 迁移）、§2（L1 `PromptComposer` / L2 `useComposerSession` / L3 轻薄外壳 + 迁移表）。 | ✅ 已对齐 |
| **产品与架构设计完整性** | 5. 对 `packages/api-mocks/` 给出结构化连接器预设场景矩阵及状态判定/UI 处理规范，且与非 `?mode=mock` Fail-Closed 一致 | `docs/design/lares-r2-core-modules-redesign.md` §3.2–3.4（`lares.connector.v2`、9 大单态 + `connector_matrix` 矩阵、5 条 Fail-Closed 红线与 `TransportResult<T>`）。 | ✅ 已对齐 |
| **清理清单、规划与约束检查** | 6. 全仓冗余清单逐项给出 `保留/合并/降级/下线`、影响面与迁移顺序；路线图含阶段目标、依赖与客观验收门禁（含 `summary.json`） | `docs/architecture/lares-cleanup-and-production-roadmap.md` Part 1 §1.1–1.5（全仓决策表）、Part 3（P0–P4 阶段目标、依赖、写域与门禁命令）及附录 `temp/integration-test-runs/<run-id>/summary.json` 规范。 | ✅ 已对齐 |
| **清理清单、规划与约束检查** | 7. 核查全部设计方案无违反 `AGENTS.md` 硬性不变量的内容 | 本文档 §4 逐条核验全部 8 项不变量（全套 5 份文档零违规）。 | ✅ 已对齐 |
| **清理清单、规划与约束检查** | 8. `git status` / `git diff` 核验业务源码零改动，无任何未决占位符或前后矛盾 | `rg` 扫描 5 份交付文档未发现任何未决占位符；`git diff` 仅修改 `docs/README.md`；`node scripts/check-docs.mjs` 全量校验通过；§2.3 完成跨文档一致性裁决。 | ✅ 已对齐 |

---

## 4. `AGENTS.md` 八大硬性不变量全量合规声明

对五件套全部设计方案与建议命令进行独立逐条核查，确认 **零违规**：

| # | `AGENTS.md` 硬性不变量 | 全套文档（5 份）合规核查结论 |
|---|---|---|
| **1** | **禁止运行 `-race` 检测** | **完全合规**：全套文档中所有出现 `-race` 的位置均为明确禁令（`严禁运行 -race` / `禁用 -race` / `零 -race`），所有 Go 验证命令统一规定为 `CGO_ENABLED=0 go test -count=1 ./...` 与 `go vet ./...`。同时在 `lares-cleanup-and-production-roadmap.md` §1.5 显式覆盖外部全局 Skill `/Users/yeisme/.agents/skills/herdr-worktree-parallel-delivery/SKILL.md:52` 中的通用 `-race` 示例，确保仓内执行永不触发竞态检测。 |
| **2** | **禁止重型编辑器 / IDE / 状态壳（含定向豁免）** | **完全合规**：所有重构方案（`PromptComposer`、`ThreadComposer`、`CenteredAgentBar`、资产版本 Diff 审阅、`GitDiffPane`）均严禁引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；代码/Diff 维持只读审阅与本地编辑器拉起；唯一允许的例外严格收敛在 `apps/web/src/pages/fleet/XtermTerminalView.tsx` 按需懒加载 `@xterm/xterm` 及官方终端 addon（`addon-fit`、`addon-search`、`addon-web-links`），并强制保留 `TerminalView.tsx` 栅格逃生口。 |
| **3** | **`lares-node` 零监听端口** | **完全合规**：`lares-node` 始终保持 `CGO_ENABLED=0` 静态构建与 `serve --stdio` NDJSON（`lares.node.v1`）单通道通信，零 TCP/UDP/Unix 监听端口；隧道转发目标默认仅限 `127.0.0.1` / `::1` 回环地址。 |
| **4** | **预览 Origin 隔离与敏感情境阻断** | **完全合规**：`PreviewOriginManager` 隔离策略维持不变，绝不向预览源暴露 `pa_session` Cookie 或 `localStorage`；`node/internal/fsx`、`desktop/localbridge.go` 与 `ChannelGateway` DLP 策略双层默认阻断 `.ssh/`、`.env*`、`*.pem`、`*.key` 及敏感路径泄露；`lares://asset/<ref>` 严禁暴露明文宿主机路径。 |
| **5** | **UI 样式门禁（`scripts/check-ui-selectors.mjs`）** | **完全合规**：Web 改造方案（`LibraryPage`、`ViewPopover`、`PromptComposer`、`CenteredAgentBar`、`ConnectorsPage` 状态徽标与筛选栏）全部复用 `@pa/ui-kit` 与 `@pa/tokens` 语义令牌，零新增 `.css` 文件（`@xterm/xterm` 豁免项外）、零裸 CSS 选择器、零硬编码 hex 颜色、零原生 `<select>`。 |
| **6** | **Fail-Closed 与未知不归零** | **完全合规**：明确整改 `ConnectorsPage.tsx` 违约并统一 `isMockRequested` / `isMockModeEnabled` 门控（非 `?mode=mock` 严禁任何假数据兜底）；斜杠命令未就绪严禁退化发成纯聊天；`Goal` 完成必须具备显式 `ExecutionReceipt`（`CompletionEvidence`）；所有断连/超时产生的 `unknown` 状态只能走只读 `reconcile` 对账，严禁盲目重跑。 |
| **7** | **集成验收证据脱敏落盘** | **完全合规**：`lares-cleanup-and-production-roadmap.md` Part 3 为 P0–P4 每一阶段均明确规定通过 `node scripts/run-verification.mjs`（及 `createRedactor()` 脱敏）输出 `temp/integration-test-runs/<run-id>/summary.json`（含 `command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/` 且 `status: "passed"`）。 |
| **8** | **受保护分支、写域与不改业务源码** | **完全合规**：全部实施阶段显式要求遵守 `develop` 分支保护、PR 证据门禁与 `.githooks/pre-commit`（`LARES_WRITE_SCOPE` + `scripts/check-staged.mjs`）；本次任务本身经 `git status` / `git diff` 核验仅产出 `docs/` 规划文档与 `docs/README.md` 索引更新，业务源码零改动。 |
