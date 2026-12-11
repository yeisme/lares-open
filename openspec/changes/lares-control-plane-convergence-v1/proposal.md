# Lares 控制面收敛与非 Git 运行内核 v1（Wave 16 / P2）

## Why

在 `origin/develop@a2afc3a` 完成 Wave 15A/15B（P0 止血、Herdr 执行桥持久化、跨包契约基座与 `5+1` IA 收敛）后，Lares 控制面仍存在五组结构性耦合与多代栈并存问题，直接制约通用 Agent Team / Agent Bots 的生产级演进（Wave 17/18）：

1. **运行内核与检查点强耦合 Git Worktree 与虚构标签**：
   - `server/src/run-kernel/receipt-gate.ts:60-66` 强制要求 `lease?.local_dir` 且 `active_writer_run_ref === input.run_ref`，否则退化为 `reconcile_required`，导致调研、连接器 API、记忆整理等非 Git 任务无法签发合法的 `ExecutionReceipt`；`server/src/core.ts:7517-7527` 的 `createRunCheckpoint` 甚至为非 Git Run 自动分配 `ws_personal_assistant` worktree 租约。
   - `server/src/run-kernel/herdr-reconcile.ts:15-40` 仍依赖不一定存在的 `hc` 终端 `labels`（`pa_run`、`settled`、`effect`）做状态裁决。
   - `RunCheckpointStore`（`server/src/run-kernel/checkpoint.ts:29`）仅挂在 `http/server.ts:150,325` 路由层，尚未接入 `ControlPlane` 执行循环；同时 `WorktreeManager`（Git ref）与 `ProactiveWorkflowEngine.openCheckpoint`（人机审批闸门）三套检查点混用 `/v1/runs/:id/checkpoints` 入口。
2. **四套调度与事件循环割裂，前端自动化面板遗留裸 `fetch` 与死外壳**：
   - `server/src/runtime/scheduler.ts:18-28`、`server/src/routines/`（12 文件）、`server/src/events/`（4 文件）与 `server/src/proactive/trigger-scheduler.ts` 各自维护定时器与队列，`scheduler.ts` 既不驱动 `TriggerScheduler`，也不与 `EventTriggerRouter` 协同。
   - 前端 `apps/web/src/pages/automation/automation-types.ts:665-922` 仍保留 12 处裸 `fetch()`；未挂载路由的 `apps/web/src/features/proactive/components/`（24 文件）仅由 5 个单元测试直接引用。
3. **三套连接器与渠道栈混拼与硬编码 DLP 锁死**：
   - `server/src/connectors.ts`、`server/src/connectors-office/` 与 `server/src/channels/` 并存；`channels/connector-routes.ts:61` 在 `GET /v1/connectors` 混拼 `[...control.listConnectors(owner), ...items]`，且 `http/server.ts:1374-1388` 存在冲突路由兜底。
   - `connectors-office/index.ts:85-89` 将 `cn_wecom_stream`、`cn_dingtalk_stream`、`cn_slack_socket`、`fw_webhook` 硬编码为 `'not_configured'`；`channels/service.ts:5` 将外部通道写死为仅计数模式。
   - 前端 `SystemPage` 内仍保留重复的 `ConnectorsPanel` / `ChannelsPanel` / `TelegramBridgePanel`，`/inbox` 分散在 `OmnichannelInbox`、`NeedsYouStrip` 与 `bots/InboxView` 三处。
4. **`server/src/core.ts` 7,837 行单体膨胀**：
   - Goal、Run、Subagent 与 Approval 核心领域逻辑全部堆积在 `server/src/core.ts` 单文件中，难以独立测试与接入 Wave 17 的 RBAC / Standing-Grant / Pre-Flight 治理中间件。
5. **三套团队模型分叉与研发/垂直耦合未隔离**：
   - `server/src/teams/` 与 `server/src/social/`（18 张 `docTable` 表）各自投影团队与群聊状态；`server/src/teams/from-playbook.ts:15-25` 硬编码 4 个研发席位（`lead | researcher | implementer | reviewer`），`server/src/team-playbooks.ts:6-19` 强制要求 `herdr_template` 与 `worktree_mode`。
   - `server/src/{commerce,media,scenarios}/` 默认注册在 `http/server.ts`、`cli.ts`、`mcp.ts` 与 `main.ts`；前端 `BotsManagePage`、`TeamsManagePage` 与 `BotManagement` 三处并存。

## What Changes

本变更冻结 **Wave 16（P2）控制面收敛与非 Git 运行内核** 的全部契约、状态机、兼容门面与实施拆包，覆盖 5 项核心能力与 6 个有界子 PR（`W16-1`、`W16-2a`、`W16-2b`、`W16-3`、`W16-4a`、`W16-4b`）：

- **能力 1 `non-git-run-kernel`（`W16-1`）**：在 `ReceiptGate` 落地 5 类 `ExecutionLease` 与 5 类 `VerificationStrategy`，为非 Git 任务签发加密签名 `ExecutionReceipt`；基于 DB 绑定 + `FleetHub` `session.snapshot` + `sessionlog` 重构 `HerdrReconcilePort`（零 `hc` 标签依赖）；将 `RunCheckpointStore` 接入 `ControlPlane` 执行循环，将 `ProactiveWorkflowEngine.openCheckpoint` 转为 `ApprovalGate`，并将 `WorktreeManager` Git 检查点降级为 `host_worktree` 可选钩子。
- **能力 2 `unified-trigger-dispatcher`（`W16-2a`、`W16-2b`）**：合并 `scheduler.ts`、`routines/`、`events/` 与 `proactive/trigger-scheduler.ts` 为单一持久化 `TriggerDispatcher`（Cron IANA/DST、`once`、HMAC `webhook`、`domain_event`、Zero-LLM `no_agent` 确定性探针、`${trigger_ref}:${bucket_iso}` 幂等、Quiet Hours、DLQ 重放与 `409 reconcile_required` 守卫）；保留向后兼容门面；在 `@pa/api-client` 新增 Automation Transport（`packages/api-client/src/automation-api.ts [NEW]`）消除 `automation-types.ts:665-922` 的 12 处裸 `fetch()`；独立删除 24 个 `apps/web/src/features/proactive/components/` 文件并更新 5 个 `proactive-*.test.tsx` 测试。
- **能力 3 `channel-gateway-and-inbox`（`W16-3`）**：收敛 `connectors.ts`、`connectors-office/`、`channels/` 为 `ChannelGateway` + `ConnectorRegistry`（保留兼容重导出门面），全面对齐 `packages/contracts/src/connectors-v2.ts` 规范 10 态 `CONNECTOR_HEALTH_STATES`；修复 `GET /v1/connectors` 混拼与 `http/server.ts:1374-1388` 分发冲突；以可配置 `dlp_mode`（`deviceLocked` 强退 `count_only`）替换 `channels/service.ts:5` 硬锁与 `connectors-office/index.ts:85-89` 硬编码；维持 `egress.ts` DNS pinning SSRF 防护与 429 熔断；合并 `system/` 重复连接器面板至 `/connectors`，并将 `OmnichannelInbox`、`NeedsYouStrip` 与 `InboxView` 收口至统一 `/inbox`。
- **能力 4 `control-plane-modularization`（`W16-4a`）**：将 7,837 行 `server/src/core.ts` 按领域拆分为 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`，`core.ts` 降级为向后兼容门面。
- **能力 5 `agent-team-and-vertical-isolation`（`W16-4b`）**：合并 `teams/` 与 `social/` 核心协同为统一 `AgentTeam` + `GroupThread`（保留兼容重导出门面服务 14 个次级调用方）；解除 `team-playbooks.ts` 的 `herdr_template`/`worktree_mode` 强制要求与 `from-playbook.ts:15-25` 的 4 席位研发锁死；为 `server/src/{commerce,media,scenarios}/` 路由、CLI 与 MCP 增加默认关闭的特性开关；合并前端 `BotsManagePage` + `TeamsManagePage` 并移除重复 `BotManagement`。

## Dependencies

- **前置 OpenSpec**：`lares-wave15-closeout-and-herdr-bridge-v1`（Wave 15A/15B）：
  - `W15B-1` 落地 `FleetHerdrCoreClient` DB 持久化绑定，为 `W16-1` `HerdrReconcilePort` 提供持久 `(run_ref, command_ref)` 映射；
  - `W15B-2` / `W15B-3` 落地 `@pa/contracts` `lares.connector.v2` / `TransportResult<T>` / `ConnectorsTransport`，为 `W16-2a` 与 `W16-3` 消除裸 `fetch` 奠基；
  - `W15B-4` 落地 `ADR 0009` `5+1` 导航结构（`/inbox`、`/agents?view=automation`、`/connectors`、`/bots`），为 `W16-2b` / `W16-3` / `W16-4b` 前端收敛提供目标宿主。
- **架构与门禁基线**：`docs/architecture/lares-wave15-plus-production-plan.md`（§2.1–§2.4、§3.2 Wave 16）、`docs/adr/0009-ia-5-plus-1-convergence.md`、`AGENTS.md` 八项硬性不变量（严禁 `-race`、禁止引入禁用重型编辑器壳、`check-ui-selectors.mjs`、Fail-Closed 与未知不归零、脱敏集成证据、`LARES_WRITE_SCOPE` `<= 50` 路径）。

## Scope

- **服务端控制面**：`server/src/run-kernel/`、`server/src/core.ts`、`server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`、`server/src/runtime/{scheduler.ts,worktree.ts}`、`server/src/routines/`、`server/src/events/`、`server/src/proactive/`、`server/src/connectors.ts`、`server/src/connectors-office/`、`server/src/channels/`、`server/src/teams/`、`server/src/social/`、`server/src/team-playbooks.ts`、`server/src/{commerce,media,scenarios}/`、`server/src/http/server.ts`、`server/src/cli.ts`、`server/src/mcp.ts`、`server/src/main.ts`、`server/src/db/`、`server/tests/`。
- **共享包**：`packages/contracts/src/`（引用并对齐 `connectors-v2.ts`、`agent-events.ts`、`proactive/`、`run-kernel`）、`packages/api-client/src/automation-api.ts [NEW]`（及 `index.ts`、`inbox-api.ts`、`channels-api.ts`）。
- **Web 工作台**：`apps/web/src/pages/automation/`、`apps/web/src/pages/agents/`、`apps/web/src/features/proactive/components/`（删除 24 文件）、`apps/web/src/pages/system/`、`apps/web/src/pages/connectors/`、`apps/web/src/components/inbox/`、`apps/web/src/components/office/NeedsYouStrip.tsx`、`apps/web/src/pages/bots/`、`apps/web/src/App.tsx`、`apps/web/tests/`。

## Non-goals

- **不包含 Wave 17（P3）能力**：多用户 Workspace RBAC / `actor_identities` / `resource_acls`、Standing-Grant `assistant_approval_grants`（`top_level_only`）、Pre-Flight Reserve-Commit-Release 预算预扣、多 Provider 配额与哈希链审计导出（`server/src/audit/ [NEW]`）、DAG `DelegationPacket` / `TriageIntake`（`server/src/triage/ [NEW]`）/ 5s-10s SLA、`AssetAndMemoryService` 与 `/memory approval`（上述能力归属 `lares-production-governance-v1`）。
- **不包含 Wave 18（P4）能力**：`apps/mobile-native/` Capacitor 打包、`dev-host` 插件外置、`OfficeScene` / `photos` / `spatial` 剥离与 `App.tsx` 终态裁剪（归属 `lares-mobile-and-extensions-v1`）。
- **不引入禁止依赖或跳过门禁**：严禁 `go test -race`、严禁引入 Monaco/CodeMirror/xterm/TipTap/Yjs/CopilotKit/TanStack/Redux/dnd-kit、严禁在无 `?mode=mock` 时回退假数据、严禁绕过 `scripts/check-ui-selectors.mjs` 与 `scripts/check-staged.mjs`。

## Owner and boundary

### 1. Owner 与兼容门面策略（Compatibility Facades）

`agent/lares` 为唯一控制面、契约与前端消费端 owner。为避免在合并冗余栈时打断次级调用方并保证每个子 PR 暂存路径 `<= 50`，本变更在原入口模块保留类型安全的薄兼容门面：

1. **调度与预算门面（`W16-2a`）**：`server/src/routines/{service,orchestrator,budgets}.ts`、`server/src/runtime/scheduler.ts`、`server/src/events/routes.ts` 保留 `routinesFor`、`stagedFor`、`budgetsFor`、`startScheduler` 与 `agentEventsFor` 薄门面委托给 `TriggerDispatcher`，确保 `main.ts`、`resident/service.ts`、`packs/`、`hiring/service.ts`、`channels/telegram.ts:963`、`runtime/native-tools.ts:874` 等次级调用方零中断。
2. **连接器与渠道门面（`W16-3`）**：`server/src/connectors.ts`、`server/src/connectors-office/index.ts`、`server/src/channels/service.ts` 保留向后兼容重导出与委托包装给 `ChannelGateway` + `ConnectorRegistry`，平滑服务 `office-bridge.ts`、`social/browser-copilot.ts`、`push/`、`packs/`、`steward/`、`core.ts` 与 `main.ts`。前端保留 `apps/web/src/pages/bots/InboxView.tsx` 与 `apps/web/src/components/office/NeedsYouStrip.tsx`（含 `NeedsYouChip` / `PendingQuestionChip` / `memoryVisibleUnderLock`）作为指向统一 `/inbox` 的薄兼容嵌入组件，避免破坏既有布局嵌入点。
3. **`core.ts` 兼容门面（`W16-4a`）**：`server/src/core.ts` 在拆分出 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]` 后，通过组合委托与 re-export 保持 `ControlPlane` 公共方法签名不变，防止一次性改动所有外部调用文件突破 50 路径上限。
4. **团队与社交门面（`W16-4b`）**：`server/src/teams/` 与 `server/src/social/` 保留向后兼容重导出门面给 `AgentTeam` + `GroupThread` 服务层，保障 `bots/continuity.ts`、`cli.ts`、`contracts/lares-bot.ts`、`core.ts`、`demo-live.ts`、`demo.ts`、`http/server.ts`、`main.ts`、`mcp.ts`、`panes/index.ts`、`queue/admission-boundary.ts`、`routines/orchestrator.ts`、`routines/setup-routes.ts`、`scenarios/index.ts` 共 14 个次级调用方 100% 类型安全。

### 2. 回滚策略（Rollback Strategy）

- **`W16-1`**：`ReceiptGate` 通过 `lease_kind` 判别分支，`host_worktree` 路径保持既有行为；`RunCheckpointStore` 在 `ControlPlane` 中以开关或幂等追加表 `assistant_state` 运行，若出现兼容异常可单独回退执行循环挂载钩子，已写入的 `assistant_state` 与 `assistant_kernel_runs` 记录保持向后兼容，无破坏性删表。
- **`W16-2a` / `W16-2b`**：`W16-2a` 保持 `routines/` 与 `events/` 兼容门面与原有数据库表，可在单 PR 内将定时器调度切回旧循环；`W16-2b` 单独承担 24 文件删除与 5 个单测迁移，若发生 UI 回归可直接 `git revert` 该单一删除提交而不影响后端 `TriggerDispatcher`。
- **`W16-3`**：保留 `connector_center` 持久化数据与 `connectors-v2.ts` schema；`/v1/connectors` 修复通过 `ConnectorRegistry` 聚合实现，可通过路由开关或兼容适配器回退 `ControlPlane` 旧连接器投影而不丢配置数据。
- **`W16-4a` / `W16-4b`**：`W16-4a` 为纯服务端内部重构且 `core.ts` 保留门面，回滚只需恢复门面直实现；`W16-4b` 中 `commerce/`、`media/`、`scenarios/` 通过特性开关（默认关闭）隔离而非物理删码，紧急情况下打开开关即可恢复旧垂直接口。

### 3. M1 子 PR 映射与 `LARES_WRITE_SCOPE` 拆分（严格 `<= 50` 路径/提交）

| 子 PR | 对应能力与核心交付 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 |
|---|---|---|---|---|
| **W16-1** | `non-git-run-kernel`：5 类 `ExecutionLease` + 5 类 `VerificationStrategy`、`HerdrReconcilePort`（DB + `FleetHub` + `sessionlog`）、`RunCheckpointStore` 接入 `ControlPlane`、`openCheckpoint` 转 `ApprovalGate`、`worktree.ts` 降级可选钩子 | `server/src/run-kernel,server/src/core.ts,server/src/main.ts,server/src/http/server.ts,server/src/runtime/worktree.ts,server/src/proactive/workflow-engine.ts,server/src/db,server/tests,packages/contracts/src` | ~25 | `W15B-1`, `W15B-2` |
| **W16-2a** | `unified-trigger-dispatcher`（后端 + API）：合并 4 套调度循环为 `TriggerDispatcher`（Cron IANA/DST、`once`、HMAC `webhook`、`domain_event`、Zero-LLM `no_agent`、Quiet Hours、DLQ）+ 兼容门面 + `packages/api-client/src/automation-api.ts [NEW]` + `AutomationPage` 消除 `automation-types.ts:665-922` 12 处裸 `fetch` | `server/src/runtime/scheduler.ts,server/src/routines,server/src/events,server/src/proactive,server/src/main.ts,server/src/http/server.ts,packages/api-client/src,apps/web/src/pages/automation,apps/web/src/pages/agents,server/tests` | ~24 | `W15B-4` |
| **W16-2b** | `unified-trigger-dispatcher`（死外壳删除）：物理删除 24 个 `apps/web/src/features/proactive/components/` 文件，更新 5 个 `proactive-*.test.tsx` 单测指向 `/agents?view=automation` 及 `e2e/proactive-governance.spec.ts` | `apps/web/src/features/proactive/components,apps/web/tests` | ~30 | `W16-2a`（且需 `W15B-5b` 已合入） |
| **W16-3** | `channel-gateway-and-inbox`：合并 3 套连接器/渠道栈为 `ChannelGateway` + `ConnectorRegistry`（`lares.connector.v2` 10 态 + 兼容门面）、修复 `/v1/connectors` 混拼与 `http/server.ts:1374-1388`、替换 `connectors-office/index.ts:85-89` 与 `channels/service.ts:5` 硬锁为可配置 `dlp_mode`（`deviceLocked -> count_only`）、保留 `egress.ts` DNS pinning & 429 熔断、收敛 `system/` 面板至 `/connectors`、扩展 `packages/api-client/src/inbox-api.ts` 并消除 `OmnichannelInbox.tsx` L68/L377 裸 `fetch` 统一 `/inbox` | `server/src/connectors.ts,server/src/connectors-office,server/src/channels,server/src/http/server.ts,server/tests,packages/api-client/src/inbox-api.ts,apps/web/src/pages/system,apps/web/src/pages/connectors,apps/web/src/components/inbox,apps/web/src/components/office/NeedsYouStrip.tsx,apps/web/src/pages/bots/InboxView.tsx,apps/web/tests` | ~39 | `W15B-3`, `W15B-4` |
| **W16-4a** | `control-plane-modularization`：拆分 7,837 行 `server/src/core.ts` 至 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`，保留 `core.ts` 兼容门面 | `server/src/core.ts,server/src/goals,server/src/runs,server/src/subagents,server/src/approvals,server/tests` | ~24 | `W16-1` |
| **W16-4b** | `agent-team-and-vertical-isolation`：合并 `teams/` + `social/` 为 `AgentTeam` + `GroupThread`（14 调用方兼容门面）、解除 `team-playbooks.ts` 与 `from-playbook.ts:15-25` 研发硬编码、默认关闭 `server/src/{commerce,media,scenarios}/` 特性开关、合并 `BotsManagePage` + `TeamsManagePage` 并移除 `BotManagement` | `server/src/team-playbooks.ts,server/src/teams,server/src/social,server/src/commerce,server/src/media,server/src/scenarios,server/src/http,server/src/cli.ts,server/src/mcp.ts,server/src/main.ts,server/tests,apps/web/src/pages/bots,apps/web/src/App.tsx,apps/web/tests/unit/agent-assisted-dialogs.test.tsx` | ~30 | `W16-4a`（且需 `W15B-4` 已合入） |
