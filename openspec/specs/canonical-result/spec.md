# canonical-result Specification

## Purpose
Define the behavioral contract and invariants for canonical result in Lares, covering Every accepted application command SHALL return a Canonical Result; Canonical Result SHALL preserve unknown and replay semantics; Result errors SHALL be safe and actionable.
## Requirements
### Requirement: Every accepted application command SHALL return a Canonical Result
Application 层 SHALL 返回 `assistant.canonical_result.v1`，至少包含 command ref、action、status、outcome、资源引用、revision、事件/轮询引用、错误（如有）和 recovery；HTTP status、CLI exit code、MCP envelope 不得替代它。

#### Scenario: Accepted asynchronous command
- **WHEN** `run.start` 已完成 admission 但仍需 worker 执行
- **THEN** result SHALL 表达 `accepted` 或 `queued`
- **AND** SHALL 提供 run ref、events/poll 引用和可消费的 recovery
- **AND** HTTP 可返回 202，但 202 不得被解释为 succeeded

#### Scenario: Receipt gates success
- **WHEN** worker 或执行器报告完成但控制面尚未提交 ExecutionReceipt
- **THEN** result SHALL NOT 为 `succeeded`
- **AND** Run/brief SHALL 保持既有 completed/unknown 与 Receipt 门禁语义

### Requirement: Canonical Result SHALL preserve unknown and replay semantics
`unknown` SHALL 表示外部副作用是否发生无法确定，`replayed` SHALL 表示相同幂等请求命中原结果；两者不得被 adapter 降级成普通失败或第二次执行。

#### Scenario: Lost response after possible external effect
- **WHEN** transport 在外部 effect 可能已接收后中断
- **THEN** result SHALL 为 `unknown`，错误 code 为稳定的 uncertain 类 code
- **AND** recovery SHALL 指向原 command 的 reconcile
- **AND** adapter SHALL 不自动重新提交外部 effect

#### Scenario: Idempotent replay
- **WHEN** 相同 owner、action、idempotency key 和 payload digest 再次提交
- **THEN** SHALL 返回 `replayed: true`
- **AND** SHALL 返回原 command/resource/result refs
- **AND** SHALL 不新增 Run、event、outbox 或 provider call

### Requirement: Result errors SHALL be safe and actionable
Canonical error SHALL 包含稳定 code、短消息、retryable 和 recovery kind/action；不得包含 credentials、provider raw payload、隐藏 prompt、完整命令、绝对路径或未经脱敏的上游错误。

#### Scenario: Provider failure is rendered safely
- **WHEN** provider 返回包含 key 片段或内部 URL 的错误
- **THEN** result SHALL 返回控制面 error code 和安全 message
- **AND** SHALL 只保留 opaque evidence ref（如需要）
- **AND** SHALL 提供是否可 reconcile/retry 的明确提示

