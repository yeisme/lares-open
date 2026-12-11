# 异步编排合同

## ADDED Requirements

### Requirement: Admission MUST be durable before external execution

Team dispatch、Subagent spawn、Bot/Team turn 和其他外部副作用命令 MUST 先完成身份、权限、幂等、配额和预算 admission，再在同一事务写入资源、queue item、CommandReceipt、event 和 projection version。外部 Hermes/Herdr/Worktree I/O MUST 在事务提交后执行。

#### Scenario: Duplicate admission

- **WHEN** 相同 owner、scope、Idempotency-Key 与相同 digest 重试
- **THEN** 服务返回原始资源和 receipt，不重复预留预算、不重复创建 queue item 或外部 effect

#### Scenario: Conflicting admission

- **WHEN** 相同 scope/key 使用不同 payload digest
- **THEN** 服务返回 `409 idempotency_conflict`，不得修改资源、队列、预算或 outbox

### Requirement: Queued work MUST be bounded and observable

服务 MUST 区分 `accepted/queued` 与 `running`，queued work MUST 受 global/owner/team/runtime/lane 上限约束，并暴露 queue_state、priority、enqueued_at、retry/reconcile 信息。队列已满 MUST 返回 `429 queue_full` 或等价稳定错误。

#### Scenario: Active capacity full

- **WHEN** Team active capacity 已满但有限 queued capacity 可用
- **THEN** admission 成功，Run 为 accepted/queued，不得伪造 running

#### Scenario: Paused team

- **WHEN** Team 为 paused
- **THEN** 新 admission 被拒绝，已有 running 不被静默停止，queued work 不被 claim

### Requirement: Unknown external effects MUST NOT be automatically replayed

外部提交超时、连接中断、进程退出或 lease fencing 失败 MUST 将 effect/Run 收敛到 unknown 或 reconcile_required；只有安全数据库 effect 可以按 policy retry。unknown MUST 保留容量/预算语义直到 reconcile 或明确取消。

#### Scenario: Worker restart during spawn

- **WHEN** Herdr/Hermes spawn effect 在 executing 状态下进程退出
- **THEN** effect 和 Run 进入 unknown/reconcile_required，不得盲目重新 spawn

### Requirement: Lease operations MUST be fenced

Queue/outbox claim MUST 生成 lease token；heartbeat、settle、release MUST 以 token 和当前状态为条件更新。旧 worker 的迟到回调不得结算新 attempt。

#### Scenario: Stale worker settles

- **WHEN** worker A lease 过期，worker B 重新 claim 同一 effect，之后 A 才返回
- **THEN** A 的 settle 被拒绝，B 的 attempt 不被覆盖

### Requirement: Interaction lanes MUST be single-flight

每个 `(owner_ref, thread_kind, thread_ref)` MUST 有独立 lane；同一 Bot/Team 同时最多一个 active turn，其余消息按 seq FIFO 排队。unknown MUST 阻塞 lane，直到显式 reconcile/unblock/cancel。

#### Scenario: Burst messages

- **WHEN** 同一 Bot 连续提交多条消息
- **THEN** 第一条先执行并结算，后续按顺序执行，不得并行调用 runtime 或交错回复

### Requirement: Async surfaces MUST share one admission envelope

HTTP、CLI、MCP MUST 共享 `AsyncAdmissionResponse` 事实，包括 `admission_status`、`run_ref`、`queue_state`、`receipt_ref`、`accepted_at`、poll URL、events URL 和 retry hint。queued 新请求 SHOULD 返回 202，replay 返回 200；当前未完成的 surface 不得声称已满足此要求。

#### Scenario: Queued admission response

- **WHEN** Team dispatch is accepted but remains queued
- **THEN** HTTP, CLI, and MCP expose the same run ref, queue state, receipt ref, and polling links

### Requirement: Event recovery MUST be snapshot plus cursor

事件 MUST 有稳定 owner-scoped sequence；SSE 只负责通知，不承担可靠队列。cursor 过期或 missed 时，客户端 MUST 重新获取 snapshot，再从新 cursor 恢复。事件必须脱敏、去重并维持 owner 隔离。

#### Scenario: Expired cursor recovery

- **WHEN** a client resumes with an expired cursor
- **THEN** the control plane returns cursor_expired and the client can recover through a fresh snapshot and cursor
