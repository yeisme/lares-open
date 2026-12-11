## Why

客户端 v7（`client/personal-assistant` 的 change `personal-assistant-plane-agents-audit-v7`）需要控制面提供四样东西：
- Run 由谁调度（会话里的 Agent 行）；
- 让人做决定的方案决策项；
- 审计日志；
- 待办标签。

这几样现在要么不在快照里，要么没有任何接口。

## What Changes

- Run 归属：快照中的 Run 补齐 `bot_ref`、`runtime_ref`、`runtime_kind`、`template_name`、`dispatched_by`。
- 决策项 `assistant.proposal.v1`：
  - 创建：内部方法，加 CLI/MCP 工具 `proposal.create`；
  - 列表 `GET /v1/proposals`，决策 `POST /v1/proposals/:ref/decision`；
  - 快照增加 `proposals[]` 和 `approvals[]`。
- 审计 `assistant.audit_entry.v1`：从领域事件投影，提供 `GET /v1/audit`，带游标和过滤。
- 待办 `tags` 字段与校验；`GET /v1/todos?tag=`。
- 能力键：`features.run_attribution`、`features.proposals`、`features.audit_log`、`features.todo_tags`。

## Impact

- 只新增字段和路由，现有路由行为不变。`POST /v1/approvals/:ref` 继续接受 `approved|denied`，另外接受 `Idempotency-Key`。
- 只用内存加既有持久化（persistence.ts 的快照）；不连接任何外部服务。
