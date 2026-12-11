## ADDED Requirements

### Requirement: RunLifecycle SHALL be the sole authority for Run status

控制面 SHALL 通过 owner-scoped `RunRepository` 和 revision/fencing token 管理 `accepted`、`queued`、`running`、`cancelling`、`succeeded`、`failed`、`cancelled`、`unknown`、`reconciling`；外部 runtime、Herdr 或客户端不得直接写 Run status。

#### Scenario: Receipt is required for success

- **WHEN** runtime reports `done` but no control-plane `ExecutionReceipt` has passed `ReceiptGate`
- **THEN** Run SHALL NOT become `succeeded`
- **AND** it SHALL remain `running` or become `unknown` according to whether effect completion is uncertain

#### Scenario: Invalid worker transition

- **WHEN** a stale worker submits a transition with an old revision or fencing token
- **THEN** the repository SHALL reject the transition with `revision_conflict` or `worker_fenced`
- **AND** the stale worker SHALL NOT append a settlement event

### Requirement: EventSpine SHALL be deduplicated, owner-scoped, and metadata-only

`assistant.run_event.v1` SHALL use `(owner_ref, dedupe_key)` uniqueness, monotonic control-plane `seq`, source priority `native > hook > transcript`, and local blob references for正文、diff、完整命令和工具参数。

#### Scenario: Herdr gap does not change status

- **WHEN** the Herdr socket disconnects during an active Run
- **THEN** EventSpine SHALL append `observability.gap`
- **AND** Run status SHALL remain unchanged
- **AND** later transcript backfill SHALL not invent a failure transition

### Requirement: ReceiptGate SHALL separate process completion from delivered work

控制面 SHALL 在租约 worktree 中重跑 allowlisted acceptance commands and verify `ExecutionReceipt`; executor output SHALL be advisory only.

#### Scenario: Acceptance command times out

- **WHEN** a receipt check times out or its worktree lease is lost
- **THEN** the Run/brief SHALL become `unknown` with `reconcile_required`
- **AND** it SHALL NOT be marked delivered or accepted

### Requirement: Unknown effects SHALL never be replayed automatically

`unknown` SHALL retain the original command, payload digest, external opaque refs and revision. Reconcile SHALL choose `effect_confirmed`, `no_effect_proven`, or `insufficient`; only the second outcome MAY authorize a new command with a new idempotency key.

#### Scenario: Transport timeout after possible provider acceptance

- **WHEN** a write command times out after the external boundary may have accepted it
- **THEN** Run SHALL become `unknown`
- **AND** the system SHALL NOT resend the command
- **AND** the recovery result SHALL require explicit reconcile

### Requirement: Goal SHALL require independent CompletionEvidence

Run success, brief acceptance, receipt verification, or merge SHALL only create evidence references; none SHALL directly transition the linked Goal to `completed`.

#### Scenario: Run succeeds while Goal evidence is incomplete

- **WHEN** ReceiptGate accepts a Run but no explicit `CompletionEvidence` command exists
- **THEN** Goal status SHALL remain unchanged
- **AND** the receipt MAY be referenced by a later Goal completion request

### Requirement: Repository migration SHALL be additive and rollback-safe

The implementation SHALL expose repository ports for lifecycle, events, receipts, outbox and Goal evidence, and SHALL migrate from legacy snapshots using shadow comparison, conflict stop, and flag-only rollback.

#### Scenario: Legacy record lacks proof of ownership

- **WHEN** a legacy snapshot cannot be mapped to owner, revision, or payload digest
- **THEN** migration SHALL not overwrite canonical state
- **AND** it SHALL record `reconcile_required` evidence for manual recovery

## ADDED Requirements (batch-1 lifecycle hardening, delivered 2026-11-17)

### Requirement: Herdr reconcile SHALL require live-snapshot evidence

控制面 reconcile SHALL 在判定前强制刷新 hc 终端快照；仅当连接真实可用且终端在权威快照中为 `live` 时才可确认成功。内存缓存与 socket 文件存在不构成成功证据；快照拉取失败时 Run SHALL 保持 `unknown`。

#### Scenario: socket exists but terminal is dead

- **WHEN** reconcile finds the socket present but the terminal missing from a successful snapshot
- **THEN** the Run SHALL NOT be confirmed `succeeded`
- **AND** it SHALL resolve to `unknown`/failure per existing lost semantics

### Requirement: Terminal loss SHALL be detected without manual event feed

控制面 SHALL 周期比对派生 herdr 终端集合与真实快照（默认 30s，`PA_HERDR_LIVENESS_MS` 可配）；终端从成功快照中消失且 Run 未 settled 时 SHALL 走既有 `lost → unknown` 路径。快照拉取失败（断连）SHALL 不改变任何 Run 状态。

### Requirement: Runtime permission approvals SHALL not fake success after restart

`runtime_permission` 类审批的 resolver 是进程内存态；重启后对无活 resolver 的持久化审批做出决定时，控制面 SHALL 将其转为 `denied`（reason `restart_reconcile`）而非返回成功记录；执行器可重新发起审批。
