# 设计：Lares 控制面收敛与非 Git 运行内核 v1（Wave 16 / P2）

## Context

`origin/develop@a2afc3a` 在 Wave 15A/15B 收尾后，控制面仍保留四类高耦合遗留结构：
1. `server/src/run-kernel/receipt-gate.ts:60-66` 强绑 `WorktreeLease` (`lease.local_dir`)，`herdr-reconcile.ts:15-40` 依赖未稳定写入的 `hc` 终端 `labels`，且 `RunCheckpointStore`（`checkpoint.ts:29`）未接入 `ControlPlane` 执行循环，而 `core.ts:7493-7573` 仍为非 Git Run 自动签发 `isolated_worktree` 租约。
2. `server/src/runtime/scheduler.ts`、`routines/`（12 文件）、`events/`（4 文件）与 `proactive/trigger-scheduler.ts` 各自维护定时与调度循环；前端 `apps/web/src/pages/automation/automation-types.ts:665-922` 存在 12 处裸 `fetch()`，未挂载路由的 `apps/web/src/features/proactive/components/`（24 文件）仅被 5 个单元测试引用。
3. `connectors.ts`、`connectors-office/` 与 `channels/` 三栈并存，导致 `channels/connector-routes.ts:61` 在 `GET /v1/connectors` 混拼新旧数组、`connectors-office/index.ts:85-89` 硬编码 `'not_configured'`、`channels/service.ts:5` 硬锁仅计数 DLP；前端 `system/` 存在 3 个重复面板，`/inbox` 分散在 3 处组件。
4. `server/src/core.ts` 膨胀至 7,837 行，`teams/` 与 `social/`（18 张 `docTable`）并行投影，`team-playbooks.ts` 与 `from-playbook.ts:15-25` 锁死 4 研发席位与 `herdr_template`/`worktree_mode`，`server/src/{commerce,media,scenarios}/` 默认注册在全局 HTTP/CLI/MCP 入口。

## Goals / Non-Goals

**Goals**：
- 将 `RunKernel` 从 Git Worktree 解耦为 5 类 `ExecutionLease` × 5 类 `VerificationStrategy` 的通用执行证明内核，将 `HerdrReconcilePort` 切换到持久化 DB 绑定 + `FleetHub` `session.snapshot` + `sessionlog`，并将 `RunCheckpointStore` 正式接入 `ControlPlane` 主循环。
- 合并 4 套调度循环为单一持久化 `TriggerDispatcher`（含 Zero-LLM `no_agent`、时间桶幂等、Quiet Hours 与 DLQ），消除 `AutomationPage` 12 处裸 `fetch` 并拆除 24 文件 `proactive/components/` 死外壳。
- 合并 3 套连接器/渠道栈为 `ChannelGateway` + `ConnectorRegistry`（严格遵循 `lares.connector.v2` 10 态），修复 `/v1/connectors` 混拼，落地可配置 `dlp_mode`（`deviceLocked` 强退 `count_only`）与 `egress.ts` SSRF 防护，并收敛 `/connectors` 与 `/inbox`。
- 将 7,837 行 `core.ts` 拆分为 `goals/`、`runs/`、`subagents/`、`approvals/` 四大独立域模块，合并 `teams/` + `social/` 为通用 `AgentTeam` + `GroupThread`，将 `commerce/`、`media/`、`scenarios/` 隔离于默认关闭的特性开关之后。

**Non-Goals**：
- 不实现 Wave 17 的多用户 RBAC / Standing-Grant / Pre-Flight 预算预扣 / 哈希链审计 / DAG `DelegationPacket` / `TriageIntake` / `AssetAndMemoryService`。
- 不实现 Wave 18 的移动端打包与 `dev-host` / `OfficeScene` / `photos` / `spatial` 外置。
- 不删改次级调用方仍在依赖的兼容门面导出名，不引入 `-race` 检测或禁用重型编辑器壳。

---

## 决策 1：Wave 16 全局依赖与子 PR 演进 DAG

Wave 16 六个子 PR（`W16-1`、`W16-2a`、`W16-2b`、`W16-3`、`W16-4a`、`W16-4b`）严格承接 Wave 15B 产出的持久化 Herdr 绑定、契约传输层与 `5+1` IA 宿主，按以下依赖顺序推进并保障每次提交 `LARES_WRITE_SCOPE` `<= 50` 路径。**跨波次合入前置条件**：Wave 16 启动前必须确保 Wave 15B（含 `W15B-1`、`W15B-4`、`W15B-5a`、`W15B-5b` 与 `W15B-6`）已全部合入 `develop`——其中 `W16-2a` 依赖 `W15B-1`（共享 `server/src/main.ts`）与 `W15B-5b`（共享 `apps/web/src/pages/agents/`），`W16-2b`（删除 `apps/web/src/features/proactive/components/OutcomeReportPanel.tsx`）要求 `W15B-5b`（迁移 `OutcomeReportPanel.tsx` 任务树依赖）与 `W15B-6`（物理删除 `components/todo/`）先行合入，`W16-4b`（更新 `apps/web/src/App.tsx` 与 `pages/bots/`）要求 `W15B-4`（调整 `App.tsx` `5+1` 过渡路由）与 `W15B-5b`（迁移 `BotTasksTab.tsx`）先行合入，防止跨波次文件写冲突。**波次内串行合入顺序**：`W16-1`、`W16-2a`、`W16-3` 与 `W16-4b`（待 `W16-4a` 就绪后）可并行开发，但因共享修改 `server/src/proactive/workflow-engine.ts`（`W16-1` vs `W16-2a`）、`server/src/main.ts`（`W16-1` vs `W16-2a` vs `W16-4b`）与 `server/src/http/server.ts`（`W16-1` vs `W16-2a` vs `W16-3` vs `W16-4b`），合入时必须严格执行 **`W16-1` → `W16-2a` → `W16-3` → `W16-4b`** 串行 rebase 与合并。

```mermaid
flowchart TB
    subgraph W15B["Wave 15B 前置基座"]
        W15B1["W15B-1<br/>FleetHerdrCoreClient DB 持久化"]
        W15B2["W15B-2<br/>@pa/contracts & TransportResult<T>"]
        W15B3["W15B-3<br/>ConnectorsPage 传输层收敛"]
        W15B4["W15B-4<br/>5+1 scenes.ts, App.tsx & ADR 0009"]
        W15B5b["W15B-5b<br/>todo→tasks 外部迁移 (含 OutcomeReportPanel)"]
        W15B6["W15B-6<br/>物理删除 components/todo (23 文件)"]
    end

    subgraph W16["Wave 16（P2 控制面收敛）"]
        W161["W16-1<br/>非 Git ExecutionLease/VerificationStrategy<br/>+ RunCheckpointStore + HerdrReconcilePort"]
        W162a["W16-2a<br/>TriggerDispatcher 4 源合一<br/>+ Automation API & 12 fetch 迁移"]
        W162b["W16-2b<br/>删除 proactive/components 24 文件<br/>+ 迁移 5 个单测 & proactive-governance E2E"]
        W163["W16-3<br/>ChannelGateway + ConnectorRegistry<br/>+ /connectors & /inbox 收敛"]
        W164a["W16-4a<br/>core.ts 7,837 行四域拆分<br/>(goals/runs/subagents/approvals)"]
        W164b["W16-4b<br/>AgentTeam+GroupThread 去研发化<br/>+ 垂直特性开关 + BotsManage & App.tsx"]
    end

    W15B5b --> W15B6
    W15B1 --> W161
    W15B1 -.-> W162a
    W15B2 --> W161
    W15B4 --> W162a --> W162b
    W15B5b -.-> W162a
    W15B5b -.-> W162b
    W15B6 -.-> W162b
    W15B3 --> W163
    W15B4 --> W163
    W15B4 -.-> W164b
    W15B5b -.-> W164b
    W161 --> W164a --> W164b
```

---

## 决策 2：非 Git `RunKernel`、`HerdrReconcilePort` 与 `RunCheckpointStore`（`W16-1`）

### 2.1 状态机与失败恢复路径

```mermaid
stateDiagram-v2
    [*] --> accepted: Admission 幂等入账
    accepted --> queued: 入队等待调度
    queued --> running: 绑定 5 类 ExecutionLease 之一
    running --> cancelling: 收到主动停止指令
    running --> verifying: 执行完成，进入 ReceiptGate
    verifying --> succeeded: 5 类 VerificationStrategy 通过并签发 ExecutionReceipt
    verifying --> failed: 确定性断言失败 (exit_code > 0 / schema 拒绝)
    verifying --> unknown: 租约缺失/过期 或 执行超时(exit_code < 0)
    running --> unknown: 节点失联 / 进程崩溃 / 外部副作用未 ack
    cancelling --> cancelled: 确认终止
    cancelling --> unknown: 取消结果超时未知
    unknown --> reconciling: 仅允许显式对账 (禁止自动重试)
    reconciling --> succeeded: effect_confirmed + evidence_ref + CAS expected_revision
    reconciling --> failed: no_effect_proven + evidence_ref + CAS expected_revision
    reconciling --> unknown: insufficient (含 observability_disconnected)
```

### 2.2 双轴泛化契约（`ExecutionLease` × `VerificationStrategy`）

在 `server/src/run-kernel/types.ts`、`ports.ts` 与 `receipt-gate.ts` 中，将单一 `WorktreeLease` 扩展为泛化租约与可插拔验证策略：
1. **5 类 `ExecutionLease`**：
   - `control_plane_memory`：无外部宿主目录的纯控制面推理、记忆/知识整理与研究任务；由控制面持有租约锁与 `lease_revision`。
   - `artifact_sandbox`：沙箱临时产物工作区（隔离 `sandbox_dir`，不依赖 Git 仓库）。
   - `connector_session`：连接器/Webhook/IM 会话执行租约（绑定 `connector_id` 与 `channel_binding_ref`）。
   - `remote_pty`：远端或本机 `lares-node` / Herdr 终端 PTY 租约（绑定 `node_id`、`terminal_id` 与 `pty_mode`）。
   - `host_worktree`：保留给研发宿主的可选 Git Worktree 租约（兼容现有 `WorktreeLease` 与 `local_dir`）。
2. **5 类 `VerificationStrategy`**：
   - `structured_output_schema`：按预设 Zod/JSON Schema 校验结构化输出摘要并记录内容摘要（digest）。
   - `tool_receipt`：核验 `tool_ledger` 中已提交工具调用回执与幂等摘要一致。
   - `api_assertion`：对连接器投递回执或只读 API 断言状态进行验证。
   - `human_attestation`：绑定 `ApprovalGate` 的人工确认签收凭证。
   - `worktree_command`：在 `host_worktree` 或 `artifact_sandbox` 下执行 `BunAcceptanceRunner` 白名单验收命令。
3. **Fail-Closed 与租约校验边界**：
   - 无论哪种 `lease_kind`，`ReceiptGate.verify()` 必须校验 `lease.lease_status === 'active'` 且 `lease.active_writer_run_ref === input.run_ref`；任一缺失或过期均调用 `markUnknown(run, 'receipt_gate_lease_missing')` 并返回 `decision: 'reconcile_required'`。
   - 仅当 `VerificationStrategy` 返回确定性结果（`passed` / `failed`）时才签发加密签名 `ExecutionReceipt`（`schema: 'assistant.execution_receipt.v1'`，携带 `lease_kind`、`verification_strategy` 及可选 `worktree_ref`/`worktree_revision`）；超时（`timed_out || exit_code < 0`）必须转为 `unknown` 与 `reconcile_required`。
   - `ExecutionReceipt` 只作为 Run 的执行证明，不直接将关联 `Goal` 置为 `completed`（仍需独立 `CompletionEvidence`）。

### 2.3 `HerdrReconcilePort` 重构（零 `hc` 标签依赖）

彻底移除 `server/src/run-kernel/herdr-reconcile.ts:15-40` 对虚构 `terminal.labels`（`pa_run`、`settled`、`effect`）的依赖，改为三源交叉核验：
1. **DB 持久化绑定查询**：读取 Wave 15B `W15B-1` 落盘的 `FleetHerdrCoreClient` 持久化绑定表（`(run_ref, command_ref) -> (node_id, terminal_id, pty_mode)`），确认该 Run 曾真实绑定过目标终端。
2. **只读 `FleetHub` `session.snapshot`**：通过 `FleetHub` 向对应 `lares-node` 发起只读 `session.snapshot` 刷新，校验节点在线（非 `observability_disconnected`）与终端当前运行态。
3. **`node/internal/sessionlog` 增量日志核验**：结合 `sessionlog` 增量回放与退出状态：
   - 明确记录命令完成与预期终态证据 → 返回 `effect_confirmed`；
   - 明确证明命令从未投递或终端启动前即已安全中止 → 返回 `no_effect_proven`；
   - 节点离线、快照缺失或日志中断 → 一律返回 `insufficient`（维持 `unknown` + `reconcile_required`），严禁盲目重放。

### 2.4 `RunCheckpointStore` 接入与三套检查点收敛

- **主执行循环挂载**：将 `RunCheckpointStore`（`server/src/run-kernel/checkpoint.ts:29`）注入 `ControlPlane` 与 `server/src/runs/ [NEW]`，每轮（Turn）结束时按单调 `step` 写入 `messages_snapshot`、`tool_ledger`、`scratchpad`、`token_usage` 与 `guard_state`。
- **并发写防冲突（`409 checkpoint_conflict`）**：`RunCheckpointStore.append` 在 `(owner_ref, run_ref, step)` 冲突时按忽略 `created_at` 的 `isDeepStrictEqual` 校验；内容一致则幂等返回原记录，不一致则抛出 `409 checkpoint_conflict`。
- **分叉幂等（`forkFromCheckpoint`）**：`POST /v1/runs/:run/fork` 与 `http/server.ts:364-394` `checkpointAlias` 若未显式传 `Idempotency-Key`，则合成确定性键 `'checkpoint-alias:' + ref`，确保重复点击返回同一个子 `run_ref`（`step: 0` 记录 `forked_from`）。
- **崩溃恢复工具栅栏（`tool_ledger` fencing）**：`RunCheckpointStore.resumeFromLatest` 在恢复前必须扫描 `tool_ledger` 中未确认（`status === 'pending' | 'unknown'`）的带副作用工具调用；存在未确认项时必须先置为 `unknown` 走 `reconcile` 围栏，禁止直接重放外部副作用后再推进 `next_step`。
- **三套检查点职责清界**：
  - `ProactiveWorkflowEngine.openCheckpoint`（`server/src/proactive/workflow-engine.ts:78-123`）正式收敛为 `ApprovalGate`：保留 `HARD_STOP` 约束（`untrusted_instruction_detected` 禁止 `approve`）与 `resolutionId` 幂等返回；
  - `WorktreeManager.createCheckpoint`（`server/src/runtime/worktree.ts:385-514`）降级为仅在 `lease_kind === 'host_worktree'` 时触发的可选 Git refs 钩子；移除 `core.ts:7517-7527` 为非 Git Run 自动创建 `ws_personal_assistant` worktree 租约的逻辑；
  - 修正 `http/server.ts:1000-1003` 对 `POST /v1/runs/:id/checkpoints` 的路由分发，默认落入 `RunCheckpointStore`，仅当显式携带 `lease_kind === 'host_worktree'` 时附加触发 `WorktreeManager`。

---

## 决策 3：统一 `TriggerDispatcher` 与前端 `AutomationPage` 收口（`W16-2a`、`W16-2b`）

### 3.1 四源合一触发与 DLQ 流水线

```mermaid
flowchart TB
    subgraph Sources["4 类统一触发源"]
        S1["Cron (IANA 时区 + DST 感知)"]
        S2["Once (单次定时触发)"]
        S3["HMAC Webhook (验签 + 防重放)"]
        S4["DomainEvent (AgentEventBus 主题模式)"]
    end

    Sources --> Dedupe["时间桶幂等校验<br/>idempotency_key = ${trigger_ref}:${bucket_iso}"]
    Dedupe -->|重复命中| Skip["跳过 (decision: deduped)"]
    Dedupe -->|新桶触发| Quiet{"QuietHours 免打扰检查"}
    Quiet -->|drop| Drop["丢弃记录审计 (quiet_dropped)"]
    Quiet -->|queue_until_end| Defer["延后队列等待窗口结束 (quiet_queued)"]
    Quiet -->|放行 或 urgent_hard_stop_only| Mode{"执行模式门控"}

    Mode -->|mode = no_agent| Probe["Zero-LLM 确定性探针脚本<br/>(零 Token 消耗)"]
    Probe -->|断言正常| OK0["记录巡检通过，不派生 Run"]
    Probe -->|断言异常/越界| Spawn["派生 LLM Run (带因果链 correlation_id)"]
    Mode -->|mode = agent_run| Spawn

    Spawn --> Exec["执行与投递"]
    Exec -->|成功| Done["更新 lastTriggeredAtIso & 审计"]
    Exec -->|可证明未执行失败| Backoff["指数退避 retryPolicy"]
    Backoff -->|耗尽重试| DLQ1["DeadLetterQueue (status: pending)"]
    Exec -->|超时 / 5xx 副作用未知| DLQ2["DeadLetterQueue (status: reconcile_required)"]
    DLQ2 -->|调用 replay| Err409["抛出 409 reconcile_required<br/>(未对账禁止重放)"]
    DLQ1 -->|人工/自动 replay| Spawn
```

### 3.2 兼容门面与前端 12 处裸 `fetch` + 24 文件清理

1. **后端合并与门面（`W16-2a`）**：
   - 统一 `TriggerDispatcher` 接管原 `server/src/runtime/scheduler.ts`（`30s` tick / `15s` reconcile）、`routines/`（Cron/Once/Staged/Budget）、`events/`（`AgentEventBus` / `EventTriggerRouter` / `DeadLetterQueue`）与 `proactive/trigger-scheduler.ts`（`TriggerScheduler` / `flushQuietHours`）。
   - 计算 Cron 下一次触发时刻强制使用基于 `Intl.DateTimeFormat` 的 IANA 时区与夏令时（DST）解析器，杜绝 UTC 偏移硬编码。
   - 对巡检类规则默认支持 `execution_mode: 'no_agent'`（确定性脚本/HTTP/配额检查），零 LLM 调用，仅在阈值告警时通过 `ControlPlane` 派生带 `causation_id` 的 Run。
   - 在 `routines/{service,orchestrator,budgets}.ts`、`runtime/scheduler.ts`、`events/routes.ts` 保留 `routinesFor`、`stagedFor`、`budgetsFor`、`startScheduler`、`agentEventsFor` 兼容导出，内部全部委托 `TriggerDispatcher` 单例/实例映射。
2. **前端传输层与 24 文件删除（`W16-2a` & `W16-2b`）**：
   - 在 `@pa/api-client` 新增 `packages/api-client/src/automation-api.ts [NEW]`（统一返回 `TransportResult<T>`），替换 `apps/web/src/pages/automation/automation-types.ts:665-922` 的全部 12 处裸 `fetch()`（触发器 CRUD 与 dry-run、事件流、DLQ 列表与重放、kernel runs 列表、checkpoint resume/fork、guard budget override）。
   - 将原 `proactive/components/` 中有效的领域卡片能力（`IntentContract`、`ApprovalGate`/`Checkpoint`、结果报告）并入 `/agents?view=automation`（`AutomationPage`）与 `/inbox`。
   - 在独立子 PR `W16-2b` 中物理删除 `apps/web/src/features/proactive/components/` 全部 24 个未挂载文件（含 14 个顶层组件及 `checkpoint-views/` 10 个文件），并同步更新直接引用它们的 5 个单元测试（`proactive-report-panel.test.tsx`、`proactive-intent-card.test.tsx`、`proactive-components.test.tsx`、`proactive-triggers.test.tsx`、`proactive-checkpoint-panel.test.tsx`）。

---

## 决策 4：统一 `ChannelGateway`、`ConnectorRegistry` 与 `/inbox`（`W16-3`）

### 4.1 出站 SSRF 防护、429 熔断与可配置 DLP 流

```mermaid
flowchart LR
    Inbound["入站 Webhook / Stream<br/>(Feishu/Slack/Discord/WeCom/DingTalk/Telegram/Webhook)"] --> Verify["签名校验 & 防重放<br/>(webhook-generic / feishu)"]
    Verify --> Binding["查询 channel_bindings<br/>(channel_kind, account, thread) -> (workspace, target)"]
    Binding --> Inbox["写入统一 OmnichannelInbox<br/>(单向/双向会话上下文)"]

    Outbound["出站通知 / 审批卡片"] --> Lock{"control.store.deviceLocked?"}
    Lock -->|true| DLPCount["强制降级 dlp_mode = count_only<br/>(仅发送脱敏计数摘要)"]
    Lock -->|false| DLPPolicy["按通道策略应用 dlp_mode<br/>(count_only | redacted_summary | scoped_full)"]
    DLPCount --> Breaker
    DLPPolicy --> Breaker{"429 熔断器 & 凭据健康检查<br/>(10 态 CONNECTOR_HEALTH_STATES)"}
    Breaker -->|rate_limited / disabled| Abort["Fail-Closed 阻断，写入 retry_after_ms"]
    Breaker -->|ready / degraded| Pin["egress.ts: resolveSafeOutboundUrl<br/>DNS 一次解析 + 私网/元数据 IP 阻断"]
    Pin --> Send["pinnedOutboundRequest 固定 IP 出网"]
    Send -->|2xx| OK["投递成功 (status: ok)"]
    Send -->|5xx / 超时| Unknown["标记 delivery = unknown<br/>健康态转 reconcile_required (禁自动重试)"]
```

### 4.2 关键缺陷修复与前端收口

1. **规范 10 态枚举单一真源**：`ConnectorRegistry` 严格采用 `packages/contracts/src/connectors-v2.ts:21-33` 定义的 **`CONNECTOR_HEALTH_STATES`**：`ready`、`unconfigured`、`unauthorized`、`expired_token`、`rate_limited`、`degraded`、`unreachable`、`reconcile_required`、`disabled`、`unknown`。移除 `connectors-office/index.ts:85-89` 对 `cn_wecom_stream`、`cn_dingtalk_stream`、`cn_slack_socket`、`fw_webhook` 的硬编码 `'not_configured'`，改为实时读取凭证与连接探针计算健康态。
2. **修复 `/v1/connectors` 混拼与路由冲突**：修复 `server/src/channels/connector-routes.ts:61` 将 `[...control.listConnectors(owner), ...items]` 混入响应的缺陷，并清理 `server/src/http/server.ts:1374-1388` 的双重分发冲突；`GET /v1/connectors` 统一由 `ConnectorRegistry` 返回纯净 `{ schema: 'lares.connector.v2', items, total }`，`/probe`、`/test-message`、`/simulate-inbound`、`/messages` 收归 `ChannelGateway` 兼容适配器。
3. **可配置 DLP 与出站安全不变量**：取代 `server/src/channels/service.ts:5` 硬编码计数锁，引入按连接器/通道配置的 `dlp_mode: 'count_only' | 'redacted_summary' | 'scoped_full'`；当 `deviceLocked === true` 时无条件强制降级为 `count_only` 并记录审计。保留并复用 `server/src/channels/egress.ts` 的 `resolveSafeOutboundUrl` 与 `pinnedOutboundRequest`（生产环境强制忽略 `LARES_CHANNEL_ALLOW_PRIVATE_EGRESS`）。
4. **前端 `/connectors` 与 `/inbox` 收口**：
   - 将 `apps/web/src/pages/system/` 中重复的 `ConnectorsPanel.tsx`、`ChannelsPanel.tsx` 与 `TelegramBridgePanel.tsx` 能力收归 `/connectors`（`ConnectorsPage.tsx`），`SystemPage.tsx` 仅保留指向 `/connectors` 的摘要跳转卡片。
   - 统一 `/inbox`（在 `packages/api-client/src/inbox-api.ts` 补齐 `postInboxAction` 与 `/v1/inbox` 读写传输方法，消除 `OmnichannelInbox.tsx` L68 与 L377 全部裸 `fetch('/v1/inbox...')` 并改用 `@pa/api-client`），保留 `apps/web/src/pages/bots/InboxView.tsx` 与 `apps/web/src/components/office/NeedsYouStrip.tsx`（含 `NeedsYouChip` / `PendingQuestionChip` / `memoryVisibleUnderLock`）作为指向 `/inbox` 的薄兼容嵌入组件。

---

## 决策 5：`core.ts` 四域模块化拆分与 `AgentTeam` / 垂直域隔离（`W16-4a`、`W16-4b`）

### 5.1 拆分拓扑与兼容门面

```mermaid
flowchart LR
    CoreFacade["server/src/core.ts<br/>(薄兼容门面 · 保持 ControlPlane 公共签名)"]

    subgraph Domains["W16-4a 四大独立领域模块 [NEW]"]
        Goals["server/src/goals/ [NEW]<br/>createGoal / updateGoal / addObservation / completeGoal"]
        Runs["server/src/runs/ [NEW]<br/>startRun / drainQueuedRuns / reconcile / checkpoints"]
        Subagents["server/src/subagents/ [NEW]<br/>dispatchToTeam / spawnChildRun / getRunTree / handoff"]
        Approvals["server/src/approvals/ [NEW]<br/>submitActionIntent / requestApproval / decideApproval / proposals"]
    end

    subgraph TeamAndVertical["W16-4b 团队收敛与垂直隔离"]
        TeamUnified["AgentTeam + GroupThread<br/>(合并 teams/ + social/ · 保留 14 调用方门面)"]
        PlaybookGen["去研发化 Playbook<br/>(移除强制 herdr_template/worktree_mode & 4 研发席位锁)"]
        VerticalGate["特性开关隔离 (默认 OFF)<br/>commerce/ | media/ | scenarios/"]
    end

    CoreFacade --> Goals
    CoreFacade --> Runs
    CoreFacade --> Subagents
    CoreFacade --> Approvals
    Subagents --> TeamUnified
    TeamUnified --> PlaybookGen
    CoreFacade -.->|Feature Flag 启用时挂载| VerticalGate
```

### 5.2 模块边界细节

1. **`core.ts` 拆分（`W16-4a`）**：
   - `server/src/goals/ [NEW]`：接管 `createGoal`、`getGoal`、`updateGoal`、`addObservation`、`listRuns` 与 `completeGoal`（强制要求显式 `CompletionEvidence`）。
   - `server/src/runs/ [NEW]`：接管 `tick`、`startRun`、`drainQueuedRuns`、`checkHerdrLiveness`、`reconcile`、`reconcileResource`、`runFamily`、`listRunEvents`、`projectRun`、`stopRun` 与整合 `RunCheckpointStore` 的检查点管理。
   - `server/src/subagents/ [NEW]`：接管 `dispatchToTeam`、`spawnSubagent`、`startStageRun`、`spawnChildRun`、`getRunTree`、`handoffSubagent`。
   - `server/src/approvals/ [NEW]`：接管 `submitActionIntent`、`approveActionIntent`、`mutateCommitmentLoop`、`actOnNotification`、`requestApproval`、`requestCredentialImport`、`approvalGuardPreview`、`decideApproval` 与 `proposals` 生命周期。
   - `core.ts` 退化为实例化 `Store` 与组合上述 4 个服务对象的薄门面，保证外部导入方零断链。
2. **`AgentTeam` + `GroupThread` 收敛与去研发化（`W16-4b`）**：
   - 将 `server/src/teams/` 与 `server/src/social/`（共享群聊与协同投影，保留 `/standup`、`/handoff`、`/debate` 与 `OrgSpace`）收敛为统一 `AgentTeam` + `GroupThread` 模型，并在原 `teams/` 与 `social/` 保留向后兼容重导出门面，确保 `bots/continuity.ts`、`cli.ts`、`contracts/lares-bot.ts`、`core.ts`、`demo-live.ts`、`demo.ts`、`http/server.ts`、`main.ts`、`mcp.ts`、`panes/index.ts`、`queue/admission-boundary.ts`、`routines/orchestrator.ts`、`routines/setup-routes.ts`、`scenarios/index.ts` 共 14 个次级调用方类型安全。
   - 在 `server/src/team-playbooks.ts` 将 `herdr_template` 与 `worktree_mode` 改为可选字段，非研发剧本无需声明终端模板或 worktree；在 `server/src/teams/from-playbook.ts:15-25` 取消 `Seat = 'lead' | 'researcher' | 'implementer' | 'reviewer'` 硬编码限制，支持通用角色映射（研究、运营、客服、审批、内容编排等）与可配置能力标签。
   - 为 `server/src/{commerce,media,scenarios}/` 在 `http/server.ts:1485-1492`、`cli.ts`、`mcp.ts` 与 `main.ts` 引入统一特性开关（默认关闭：`LARES_ENABLE_VERTICAL_MODULES=0`）；未开启时不注册垂直路由、CLI 子命令或 MCP 工具/资源。
   - 前端将 `BotsManagePage.tsx` 与 `TeamsManagePage.tsx` 收敛为统一管理页并移除重复 `BotManagement.tsx`，同步更新 `App.tsx` 与 `apps/web/tests/unit/agent-assisted-dialogs.test.tsx`。

---

## 数据边界与兼容门面设计

1. **控制面单一权威写边界**：`RunSnapshot`、`ExecutionReceipt`、`RunCheckpoint`、`TriggerDispatcher` 规则与 `dead_letter_entries`、`channel_bindings`、`ConnectorRegistry` 仅允许控制面服务写 DB；`apps/web` 与节点仅消费投影并提交带幂等键的控制面命令。
2. **DB 增量演进（`server/src/db/`）**：所有 schema 变更均以向后兼容增量方式落地，执行 `bun run db:check && bun run db:migrate` 验证 `PGlite` 与 `PostgreSQL` 双方言一致性；旧表（如 `social/schema.ts` 18 张 `docTable`）在 Wave 16 保持兼容可读，不做破坏性 DROP。
3. **跨包契约边界**：`packages/contracts/src/connectors-v2.ts` 为健康态唯一真源；新增 `packages/api-client/src/automation-api.ts [NEW]` 严格返回 `TransportResult<T>`，非 `?mode=mock` 请求失败按 Fail-Closed 向上传播错误。

## Risks / Trade-offs

- **风险 1：`core.ts` 拆分引发循环依赖**：`runs`、`subagents`、`approvals` 与 `goals` 存在相互调用。**缓解**：提取共享只读端口接口与事件发射器，各域之间通过显式依赖注入通信，禁止直接互相 `import` 实例实现。
- **风险 2：`W16-2b` / `W16-3` 触及大量文件超出 `<= 50` 路径限制**：**缓解**：严格拆分为 `W16-2a`（~24 路径）与 `W16-2b`（~29 路径）；`W16-3` 预估 ~39 路径，提交前强制通过 `LARES_WRITE_SCOPE` 检查路径数量。
- **风险 3：移除 `connectors-office` 硬编码 `'not_configured'` 暴露真实配置缺失**：**缓解**：使用 `lares.connector.v2` 规范状态 `'unconfigured'` 与 `remediation_action: 'configure'`，引导用户通过安全凭据入口补全配置而非隐式回退假数据。
- **风险 4：关闭垂直特性开关影响历史测试**：**缓解**：在垂直域集成测试中显式传入测试期开启标志，同时新增默认关闭态断言确保核心控制面在零垂直插件下全部通过。

## Migration Plan

1. **Stage 1（`W16-1`）**：扩展 `ExecutionLease` / `VerificationStrategy` 类型与 `ReceiptGate`，重构 `HerdrReconcilePort`，将 `RunCheckpointStore` 接入 `ControlPlane`，迁移 `openCheckpoint` 与 `worktree` 钩子；跑通 `db:check`、`db:migrate` 与服务端测试。
2. **Stage 2（`W16-2a` -> `W16-2b`）**：先上线 `TriggerDispatcher` + 兼容门面 + `automation-api.ts [NEW]` + `AutomationPage` 去裸 `fetch`；合并后再于 `W16-2b` 单独删除 `features/proactive/components/` 24 文件并迁移 5 个单测。
3. **Stage 3（`W16-3`）**：上线 `ChannelGateway` + `ConnectorRegistry` + 兼容门面，修复 `/v1/connectors` 与 `dlp_mode`，同步收口前端 `/connectors` 与 `/inbox`。
4. **Stage 4（`W16-4a` -> `W16-4b`）**：先拆分 `core.ts` 为四大域并验证所有门面测试全绿；随后收敛 `teams/` + `social/`、去研发化剧本、默认关闭 `commerce/media/scenarios` 开关并合并 `BotsManagePage`/`TeamsManagePage`。
