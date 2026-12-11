## ADDED Requirements

### Requirement: 收件箱 SHALL 汇总需人处理的新类型条目

`/v1/inbox` SHALL 新增 `stage_gate`、`check_failed`、`budget` 三类，条目 MAY 带 `team_ref`、`routine_ref`、`staged_run_ref`；既有四类与字段 SHALL 保持兼容。

#### Scenario: 阶段闸门

- **WHEN** 阶段进入 `waiting_gate`
- **THEN** SHALL 出现 `stage_gate` 条目，`needs_decision` 为 true，并带 `team_ref` 与 `staged_run_ref`

#### Scenario: 检查失败

- **WHEN** 例行 firing `start_failed` 或阶段 `failed`
- **THEN** SHALL 出现 `check_failed` 条目并带 `routine_ref` 或 `staged_run_ref`

#### Scenario: 旧客户端

- **WHEN** 客户端不识别新 kind
- **THEN** 既有字段 SHALL 仍可读，`by_kind` 只增键不改既有键

### Requirement: 已读状态 SHALL 独立存储且需决定的条目不可批量已读

新类型的已读状态 SHALL 存于 `assistant_inbox_read`；`needs_decision` 条目 SHALL NOT 被批量标已读。

#### Scenario: 全部已读

- **WHEN** 用户点击「全部已读」
- **THEN** `stage_gate` 等 `needs_decision` 条目 SHALL 保持未读
