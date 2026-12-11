# Runtime 权威与事件恢复合同

## ADDED Requirements

### Requirement: Personal Assistant MUST own product truth

Personal Assistant MUST own Goal、ProductRun、Approval、CommandReceipt、Outbox intent、Team policy、Bot/Team transcript、Worktree lease、Checkpoint 和 completion evidence。Herdr/Gateway/Provider 不得成为这些对象的 canonical state。

#### Scenario: External runtime reports completion

- **WHEN** Herdr or Gateway reports a terminal completion
- **THEN** Personal Assistant records a projection and keeps Goal completion behind explicit CompletionEvidence

### Requirement: Herdr MUST remain an execution projection

Herdr terminal/pane status、OSC 7501 turn、labels、missed 和 socket connectivity MUST 作为外部事实投影。socket disconnect 或 observability gap 不得直接把 ProductRun 标为 failed 或触发重派；进程 lost before settle MUST 进入 unknown/reconcile。

#### Scenario: Herdr socket disconnect

- **WHEN** Herdr socket 断开但没有 terminal lost 的确定事实
- **THEN** 只记录 observability_disconnected，Run 状态保持原事实

### Requirement: Chat authority MUST be explicit

Personal Assistant MUST own Bot/Team Chat transcript and user delivery state；runtime 只返回 reply、delivery、unknown 或 permission result。runtime raw prompt、provider payload、credential 和完整推理不得进入 canonical state。

#### Scenario: Runtime returns a reply

- **WHEN** a runtime returns text for a Bot turn
- **THEN** the control plane appends the reply to its transcript without storing provider payload or hidden reasoning

### Requirement: Event sequence MUST be durable and owner-scoped

事件 append MUST 在 runtime transaction 内产生稳定 event sequence、source、correlation 和脱敏 data envelope；aggregate revision/event identity MUST 可去重。跨 owner 查询 MUST 返回 404 或空结果，不泄露资源存在性。

#### Scenario: Cross-owner event read

- **WHEN** owner B requests owner A's event cursor or aggregate
- **THEN** the control plane returns an empty result or not_found without revealing event existence

### Requirement: Recovery MUST distinguish observation loss from execution uncertainty

`observability_disconnected`、`events_lost`、`missed` 只表示观测缺口；`unknown/reconcile_required` 表示外部副作用结果不确定。客户端 MUST 先拉取 owner snapshot，再用 cursor 恢复；不得把 SSE 断线当作执行失败。

#### Scenario: Missed event notification

- **WHEN** the external event stream reports missed events
- **THEN** the control plane marks observation degraded and requires snapshot/cursor recovery without blind respawn

### Requirement: Projection versions MUST advance with committed events

Projection version、ETag 和 last event cursor MUST 在同一 committed transaction 中推进。旧计算结果不得覆盖新版本；动态 projection 不得 stale-if-error。静态 capabilities/playbook/template 可以使用有界 TTL，但不得包含 secrets 或 provider payload。

#### Scenario: Projection write race

- **WHEN** an older projection computation completes after a newer write
- **THEN** the older value is discarded and cannot replace the newer version

### Requirement: Migration and rollback MUST preserve unknown boundaries

从 JSONB snapshot 迁移到 normalized runtime tables MUST 幂等、可检测冲突、可输出 checksum。迁移失败不得覆盖既有状态；回滚不得重新执行未知外部 effect。启动恢复必须先完成 lease recovery/hydration，再启动 scheduler/worker。

#### Scenario: Restart during an uncertain effect

- **WHEN** the process restarts while an external effect is executing without a receipt
- **THEN** the effect remains unknown/reconcile_required and is not automatically replayed
