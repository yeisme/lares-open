## ADDED Requirements

### Requirement: ReceiptGate SHALL generalize ExecutionLease and VerificationStrategy for non-Git runs
`server/src/run-kernel/` SHALL 将 `WorktreeLease` 泛化为 5 类 `ExecutionLease`（`control_plane_memory`、`artifact_sandbox`、`connector_session`、`remote_pty`、`host_worktree`）与 5 类 `VerificationStrategy`（`structured_output_schema`、`tool_receipt`、`api_assertion`、`human_attestation`、`worktree_command`），为非 Git Run 签发 `ExecutionReceipt`。

#### Scenario: Non-Git control_plane_memory run obtains ExecutionReceipt
- **WHEN** 一个 `lease_kind` 为 `control_plane_memory` 且 `verification_strategy` 为 `structured_output_schema` 的 Run 完成执行且 Schema 校验通过
- **THEN** `ReceiptGate.verify` SHALL 签发包含 `lease_kind` 与 `verification_strategy` 摘要的 `ExecutionReceipt`（`schema: 'assistant.execution_receipt.v1'`）
- **AND** Run 状态 SHALL 经 CAS `expected_revision` 转移至 `succeeded`，且无需持有 `WorktreeLease.local_dir`

### Requirement: ReceiptGate SHALL fail closed to reconcile_required without completing Goal
非 `host_worktree` 租约 SHALL NOT 要求 `local_dir`；任何租约缺失、非 `active`、写锁不匹配或验证超时均 MUST 转移至 `unknown` 并返回 `reconcile_required`，且 `ExecutionReceipt` SHALL NOT 直接完结关联 `Goal`。

#### Scenario: Lease missing or verification timeout triggers reconcile_required
- **WHEN** 任意 `lease_kind` 的租约不存在、状态非 `active`、`active_writer_run_ref !== run_ref`，或验证策略超时（`timed_out` 或 `exit_code < 0`）
- **THEN** `ReceiptGate.verify` SHALL 将 Run 置为 `unknown` 并返回 `decision: 'reconcile_required'`
- **AND** 系统 SHALL NOT 自动重试该 Run 或将关联 `Goal` 置为 `completed`

### Requirement: HerdrReconcilePort SHALL reconcile via persisted DB bindings, FleetHub session.snapshot, and sessionlog
`server/src/run-kernel/herdr-reconcile.ts` SHALL 移除对虚构终端 `hc` `labels`（`pa_run`、`settled`、`effect`）的依赖，改为通过 `FleetHerdrCoreClient` 持久化 DB 绑定（`(run_ref, command_ref)`）、`FleetHub` 只读 `session.snapshot` 与 `node/internal/sessionlog` 增量日志交叉核验执行终态。

#### Scenario: Herdr terminal lacks hc labels but DB binding and sessionlog confirm settlement
- **WHEN** Run 进入 `unknown` 并触发 `HerdrReconcilePort.inspect`，目标终端未携带任何 `hc` `labels`，但持久化 DB 绑定匹配 `(run_ref, command_ref)` 且 `FleetHub` `session.snapshot` 与 `sessionlog` 均确认命令已正常结束
- **THEN** `HerdrReconcilePort.inspect` SHALL 返回 `effect_confirmed`
- **AND** `ReceiptGate.reconcile` SHALL 在附带 `evidence_ref` 与 CAS `expected_revision` 的前提下将 Run 结算为 `succeeded`

#### Scenario: Disconnected node or missing snapshot returns insufficient
- **WHEN** `FleetHub` 报告目标节点离线、`observability_disconnected` 或 `sessionlog` 无法证明命令结果
- **THEN** `HerdrReconcilePort.inspect` SHALL 返回 `insufficient`
- **AND** Run SHALL 保持 `unknown` 并继续等待显式对账，禁止自动重放

### Requirement: RunCheckpointStore SHALL drive ControlPlane turn persistence with conflict and fork idempotency
`RunCheckpointStore`（`server/src/run-kernel/checkpoint.ts`）SHALL 正式接入 `ControlPlane` 执行循环与 `http/server.ts` 路由层，在每个 Turn 持久化 `messages_snapshot`、`tool_ledger`、`scratchpad`、`token_usage` 与 `guard_state`，并严格执行步序号冲突校验、fork 幂等与恢复期工具围栏。

#### Scenario: Concurrent checkpoint write with divergent payload returns 409 checkpoint_conflict
- **WHEN** 两个并发写者在相同的 `(owner_ref, run_ref, step)` 提交不同内容快照（忽略 `created_at`）
- **THEN** `RunCheckpointStore.save` SHALL 保留首条持久化快照并向冲突写者抛出 `409 checkpoint_conflict`

#### Scenario: Fork idempotency replays original genesis Run
- **WHEN** 客户端使用相同的 `Idempotency-Key`（或 `checkpointAlias` 合成的 `'checkpoint-alias:' + ref`）重复调用 `POST /v1/runs/:run/fork`
- **THEN** `RunCheckpointStore.forkFromCheckpoint` SHALL 返回同一子 `run_ref`（`step: 0` 记录 `forked_from`）而不派生第二个子 Run

#### Scenario: Crash recovery fences unacknowledged tool_ledger entries
- **WHEN** 发生进程崩溃后调用 `RunCheckpointStore.resumeFromLatest`，且最新检查点的 `tool_ledger` 含有状态为 `pending` 或 `unknown` 的带副作用工具调用
- **THEN** 恢复流程 MUST 先将对应副作用置为 `unknown` 围栏并要求显式 `reconcile` 结算，SHALL NOT 在未对账前自动重放该工具调用或推进 `next_step`

### Requirement: ProactiveWorkflowEngine and WorktreeManager checkpoints SHALL converge to their respective boundaries
`ProactiveWorkflowEngine.openCheckpoint`（`server/src/proactive/workflow-engine.ts:78-123`）SHALL 收敛为 `ApprovalGate`；`WorktreeManager.createCheckpoint`（`server/src/runtime/worktree.ts`）SHALL 降级为仅在 `lease_kind === 'host_worktree'` 时触发的可选钩子，且 `core.ts:7493-7573` SHALL NOT 为非 Git Run 自动创建 worktree 租约。

#### Scenario: ApprovalGate enforces HARD_STOP on untrusted instruction checkpoint
- **WHEN** 收敛后的 `ApprovalGate` 收到 `kind === 'untrusted_instruction_detected'` 且 `action === 'approve'` 的裁决请求
- **THEN** 控制面 SHALL 拒绝该请求并返回 `409 HARD_STOP`，同时保留 `resolutionId` 幂等重放语义
