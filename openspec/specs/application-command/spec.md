# application-command Specification

## Purpose
Define the behavioral contract and invariants for application command in Lares, covering All supported entry points SHALL dispatch one Application Command; Application Command SHALL enforce identity, schema and approval centrally; Action catalog SHALL describe behavior and recovery.
## Requirements
### Requirement: All supported entry points SHALL dispatch one Application Command
HTTP、`pa` CLI 和 stdio/HTTP MCP 对同一业务动作 SHALL 解析为同一 `assistant.application_command.v1`，不得在入口层复制领域状态转换或外部副作用。

#### Scenario: Three entry points produce one command
- **WHEN** owner 通过 HTTP、CLI 和 MCP 提交语义相同的 `run.start` 参数
- **THEN** 三个请求 SHALL 使用相同的 action/version、规范化参数和 payload digest
- **AND** SHALL 进入同一个 Application dispatcher
- **AND** SHALL 最多产生一个 canonical admission 和一个外部 effect

#### Scenario: Unknown action is rejected consistently
- **WHEN** 任一入口提交 action catalog 中不存在的 action
- **THEN** adapter SHALL 返回稳定的 `action_not_found`
- **AND** SHALL 不创建 Run、event、outbox 或 idempotency effect

### Requirement: Application Command SHALL enforce identity, schema and approval centrally
Application 层 SHALL 固定 owner/actor/source 上下文、校验 action schema、owner scope、Approval/confirm digest 和资源 revision；入口不得绕过这些检查。

#### Scenario: Cross-owner access is indistinguishable from absence
- **WHEN** actor 使用另一个 owner 的 resource ref 调用读或写 action
- **THEN** Canonical Result SHALL 使用 not-found 语义
- **AND** SHALL 不泄露资源存在、状态、标题或事件内容

#### Scenario: Approval digest changes before execution
- **WHEN** 已审批 command 的规范化参数或 digest 在执行前变化
- **THEN** Application SHALL 拒绝执行并返回 `approval_digest_mismatch`
- **AND** SHALL 保留原 command 的审计记录而不执行新的副作用

### Requirement: Action catalog SHALL describe behavior and recovery
每个公开 action SHALL 声明版本、参数 schema、读写属性、幂等要求、owner scope、approval、兼容 alias 和 recovery policy，并可被 HTTP、CLI、MCP discovery 读取。

#### Scenario: Discovery without CLI
- **WHEN** MCP client 只能访问 `pa.search` 和 action catalog resource
- **THEN** SHALL 获得调用所需的参数、幂等要求、错误恢复提示和 CLI 等价命令
- **AND** SHALL 不需要调用本机 `help` 才能安全执行

