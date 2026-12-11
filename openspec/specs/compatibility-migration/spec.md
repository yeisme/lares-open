# compatibility-migration Specification

## Purpose
Define the behavioral contract and invariants for compatibility migration in Lares, covering Legacy HTTP, CLI and MCP entry points SHALL remain compatible during migration; Migration SHALL be additive, observable and free of external-effect double writes; Backfill SHALL be restart-safe and stop on ambiguity; Rollback SHALL preserve canonical history and unknown safety.
## Requirements
### Requirement: Legacy HTTP, CLI and MCP entry points SHALL remain compatible during migration
迁移期间已有路径、命令、action alias 和旧字段 SHALL 继续可发现并转发到 Application Command；旧 renderer 可以保留字段，但不得维护第二套领域状态机。

#### Scenario: Legacy alias dispatch
- **WHEN** 旧 CLI 命令或 HTTP path 被调用
- **THEN** adapter SHALL 解析为 catalog 声明的 canonical action
- **AND** SHALL 返回可由旧客户端读取的响应
- **AND** canonical result SHALL 保留同一 command/resource identity

#### Scenario: Legacy response cannot hide unknown
- **WHEN** canonical result 为 unknown/reconcile_required
- **THEN** legacy renderer SHALL 保留可表达未知的状态和恢复提示
- **AND** SHALL NOT render it as ordinary failed or completed

### Requirement: Migration SHALL be additive, observable and free of external-effect double writes
新增 schema、idempotency records、events、projections 和 result fields SHALL 先 additive；shadow-read 可比较结果，但不得在旧路径和新路径各执行一次外部副作用。

#### Scenario: Shadow command
- **WHEN** 旧入口处于 shadow mode
- **THEN** SHALL construct and compare a canonical command/result projection
- **AND** SHALL NOT create a second Run, outbox, notification or provider call
- **AND** mismatches SHALL be recorded as safe metadata for investigation

### Requirement: Backfill SHALL be restart-safe and stop on ambiguity
旧 snapshot/记录只可在目标 canonical record 缺失且 identity/digest 可确定时幂等 backfill；冲突、缺失证据或 revision 倒退 SHALL 停止并要求 reconcile/owner。

#### Scenario: Conflicting legacy record
- **WHEN** backfill 发现旧 snapshot 与 canonical record 的 digest 或 revision 冲突
- **THEN** SHALL not overwrite either record
- **AND** SHALL record a migration conflict with recovery instructions
- **AND** restart SHALL produce the same conflict without duplicate effects

### Requirement: Rollback SHALL preserve canonical history and unknown safety
回滚 SHALL 通过 action dispatch flag/version 或只读降级实现，不删除 canonical records、不重放 outbox、不把 unknown 改成 failed。

#### Scenario: Rollback during an uncertain run
- **WHEN** canonical dispatch is disabled while an external Run is unknown
- **THEN** old aliases MAY render the canonical state
- **AND** no new external submission SHALL be made automatically
- **AND** the original Run SHALL remain reconcileable after rollout is restored

### Requirement: Migration SHALL be accepted only with cross-entry and recovery evidence
迁移验收 SHALL 包含 HTTP/CLI/MCP 等价性、幂等 replay/conflict、unknown/reconcile、owner isolation、restart/backfill/rollback 和 no-double-write 证据。

#### Scenario: Cutover gate
- **WHEN** a write action is switched to canonical dispatch
- **THEN** its contract fixtures and failure-injection tests SHALL pass
- **AND** rollback and reconcile runbooks SHALL be available
- **AND** no action SHALL be marked migrated without evidence refs

