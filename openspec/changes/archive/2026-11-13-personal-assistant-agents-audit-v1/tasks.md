# Tasks

- [x] 1.1 [PHASE: BACKEND] Run 归属：在所有生成路径写入 `dispatched_by`、`bot_ref`、`runtime_ref`、`runtime_kind`、`template_name`；快照投影这些字段；`projectPane` 输出 `terminal_id`、`run_ref`；capabilities 声明 `run_attribution`。
- [x] 1.2 [PHASE: BACKEND] 决策项：`Proposal` 类型与 Store、持久化、`createProposal`、MCP/CLI `proposal.create`、`GET /v1/proposals`、`POST /v1/proposals/:ref/decision`（幂等、If-Match、错误码表）、过期、steer 注入、fake 种子；快照 `proposals[]`、`approvals[]`；capabilities 声明 `proposals`。
- [x] 1.3 [PHASE: BACKEND] 审计：事件 → `assistant.audit_entry.v1` 投影（actor、aggregate、outcome、detail 白名单与打码）；`GET /v1/audit`（游标、过滤、limit）；capabilities 声明 `audit_log`。
- [x] 1.4 [PHASE: BACKEND] 待办标签：`todo-types.ts`、`todos.ts` 校验与 `?tag=`、种子标签；capabilities 声明 `todo_tags`。
- [x] 1.5 [PHASE: BACKEND] 测试 `tests/agents-audit.test.ts`（归属、决策状态机、幂等、跨 owner、审计过滤与打码）以及 `tests/todos.test.ts` 的标签用例；Verification：`bun run check`。
