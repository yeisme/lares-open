# recovery-idempotency Specification

## Purpose
Define the behavioral contract and invariants for recovery idempotency in Lares, covering Write commands SHALL be idempotent by owner, action and payload digest; Uncertain effects SHALL be reconcile-only; Reconcile SHALL be bound to the original command identity; Automatic retry SHALL be restricted to provably unexecuted failures.
## Requirements
### Requirement: Write commands SHALL be idempotent by owner, action and payload digest
所有会产生状态或外部副作用的 Application Command SHALL 要求稳定幂等 key，并持久化 owner、action、key、payload digest、原始 command ref、result 和 effect refs。

#### Scenario: Same key and same digest
- **WHEN** client 重试同一 owner/action/key/digest 的写命令
- **THEN** SHALL 返回原始结果并标记 `replayed`
- **AND** SHALL 不新增 event、outbox、通知、Run 或 provider call

#### Scenario: Same key and different digest
- **WHEN** client 使用同一 key 提交不同规范化参数
- **THEN** SHALL 返回 `idempotency_conflict`
- **AND** SHALL 不覆盖原记录、不执行新副作用
- **AND** recovery SHALL 指示客户端生成新的 key 并重新确认意图

### Requirement: Uncertain effects SHALL be reconcile-only
发生 timeout、transport interruption、worker loss、进程退出或外部响应丢失且无法证明未执行时，Application SHALL 保留原 command 和 effect identity，将状态置为 `unknown`/`reconcile_required`，禁止自动重放。

#### Scenario: Process exits during external write
- **WHEN** worker 在外部写入返回前退出
- **THEN** canonical result SHALL 为 `unknown`
- **AND** control plane SHALL 不创建第二个外部 write
- **AND** only `reconcile` SHALL be allowed to query and settle the original effect

#### Scenario: Reconcile proves no effect
- **WHEN** reconcile 使用外部 opaque ref 和审计证据确认原 effect 未发生
- **THEN** SHALL 记录该证据和原 revision
- **AND** 如需再次执行 SHALL 创建新的 command 和新的 idempotency key
- **AND** SHALL 不修改原 unknown command 的历史结果

### Requirement: Reconcile SHALL be bound to the original command identity
`reconcile` SHALL 校验原 command ref、payload digest、resource revision、owner scope 和外部 opaque ref；冲突时停止，不得猜测或使用客户端新 payload。

#### Scenario: Reconcile with altered payload
- **WHEN** client 用不同 digest 调用原 unknown command 的 reconcile
- **THEN** SHALL 返回 `reconcile_identity_conflict`
- **AND** SHALL 保持原 command 为 unknown
- **AND** SHALL require a separately approved new command if intent changed

### Requirement: Automatic retry SHALL be restricted to provably unexecuted failures
只有 catalog 明确标记且控制面已证明 effect 未提交的 dependency/queue failure 才可自动 retry；不确定副作用、审批拒绝、幂等冲突和 unknown 均不得自动 retry。Application SHALL never retry an uncertain effect automatically。

#### Scenario: Safe dependency failure
- **WHEN** admission transaction 回滚且没有 outbox/effect ref 被提交
- **THEN** 可按 action policy 使用 backoff retry
- **AND** 每次尝试 SHALL 使用可审计的 attempt/ref
- **AND** 如果之后无法证明是否提交则立即转为 unknown

