## ADDED Requirements

### Requirement: 预算 SHALL 以运行次数为主并且未知不归零

`RunBudget` SHALL 支持 `runs_per_hour`、`runs_per_day`、`tokens_per_day`。运行次数始终可知；token 只统计网关已上报的部分，未上报调用 SHALL 单列为 `unknown_calls_day`，SHALL NOT 当作 0 也 SHALL NOT 触发暂停。

#### Scenario: token 用量不全

- **WHEN** 部分调用无 token 上报
- **THEN** `tokens_known_day` SHALL 只含已知值，`unknown_calls_day` SHALL 计数，UI SHALL 标明「未完全统计」

### Requirement: 80% 提醒一次，100% 暂停自动化

达到 `warn_ratio`（默认 0.8）SHALL 提醒一次（`warning`，收件箱 `budget`）；达到 100% SHALL 暂停自动化，触发返回 409 `budget_exceeded` 并记 `budget_paused`；SHALL NOT 终止进行中的 Run，SHALL NOT 拦截用户直接对话。

#### Scenario: 达到 80%

- **WHEN** 已知用量首次达到上限的 80%
- **THEN** 状态 SHALL 为 `warning`，且只产生一条提醒

#### Scenario: 达到 100%

- **WHEN** 用量达到上限
- **THEN** 状态 SHALL 为 `paused`，自动触发被拒，进行中的 Run 继续

#### Scenario: 用户直接对话

- **WHEN** 预算已暂停，用户直接给 Bot 发消息
- **THEN** SHALL 不被预算拦截

### Requirement: 恢复 SHALL 显式

`POST /v1/budgets/:kind/:ref/resume` SHALL 清除 `paused_at`；预算窗口滚动不自动恢复已暂停状态之外的人为决定。

#### Scenario: 恢复

- **WHEN** 用户调用 resume
- **THEN** `paused_at` SHALL 被清除，`state` 按当前用量重算

### Requirement: 能力位

`run_budgets_v1` 缺省 false；关闭时预算接口 SHALL 不可用且 UI SHALL 不显示面板。

#### Scenario: 关闭

- **WHEN** `run_budgets_v1` 不为 true
- **THEN** 队列页 SHALL 不渲染 `BudgetPanel`
