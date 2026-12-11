## ADDED Requirements

### Requirement: 分阶段派发 SHALL 为显式选择且默认关闭

`dispatchToTeam` SHALL 接受 `staged?: boolean`，服务端默认 false，未声明时行为与现状一致（只启动 lead）。

#### Scenario: 未勾选

- **WHEN** 派发时 `staged` 缺省
- **THEN** SHALL 保持原有 lead-only 行为，不创建 `StagedRun`

#### Scenario: 能力位关闭

- **WHEN** `staged_playbook_v1` 为 false 且 `staged: true`
- **THEN** SHALL 拒绝并说明能力未开启

### Requirement: 编排器 SHALL 按剧本阶段推进并写交接包

编排器 SHALL 监听 `run.status_changed`；阶段 Run 完成后 SHALL 复用 handoff 写交接包并启动下一阶段，遵守 `max_subagent_depth` 与 `policy.max_concurrent_runs`。`ControlPlane.startStageRun` SHALL 不要求父 run 处于 active。

#### Scenario: 阶段完成

- **WHEN** 阶段 Run 结束
- **THEN** 该阶段 SHALL 为 `ended`，`handoff_ref` 已写入，下一阶段启动

#### Scenario: 并发已满

- **WHEN** 启动下一阶段会超过 `policy.max_concurrent_runs`
- **THEN** SHALL 等待而非越限启动

### Requirement: 阶段 Run SHALL 遵循剧本声明的工作树隔离

编排器 SHALL 把 `TeamPlaybookStage.worktree_mode` 传给 `startStageRun`：`isolated_worktree` 阶段 SHALL 获得独立工作树租约（分支 `wt/<staged_run_ref>/<stage_id>`，重试复用同一租约）；`inherit_readonly` 阶段 SHALL 只读继承最近一个更早的隔离阶段的工作树（没有时继承根 run 的工作树）。阶段 SHALL 在投影中暴露 `worktree_mode` 与 `worktree_ref`。

#### Scenario: 实施与评审

- **WHEN** 剧本为「调研（inherit_readonly）→ 实施（isolated_worktree）→ 评审（inherit_readonly）」
- **THEN** 实施阶段的 run SHALL 持有 `wt_` 租约且为写者；评审阶段 SHALL 以只读方式挂在同一 `worktree_ref`

### Requirement: 闸门 SHALL 在超审批上限或检查点处等待人工

下一阶段超过 `approval_tier_ceiling` 或需检查点时，阶段 SHALL 进入 `waiting_gate` 并产生收件箱 `stage_gate`；批准后继续，驳回后 `StagedRun` SHALL 终止。

#### Scenario: 批准

- **WHEN** 用户对 `waiting_gate` 阶段 `approve`
- **THEN** SHALL 记录 `decided_by / decided_at` 并启动该阶段

#### Scenario: 驳回

- **WHEN** 用户 `reject`
- **THEN** SHALL 记录决定，StagedRun SHALL 不再推进

### Requirement: 失败 SHALL NOT 自动重试，unknown SHALL 只对账

阶段失败 SHALL 进入 `failed` 并产生 `check_failed`，只能经 `POST .../stages/:stage/retry` 显式重试；阶段 Run 变 `unknown` SHALL 进入 `needs_reconcile`，不得重发。

#### Scenario: 阶段失败

- **WHEN** 阶段 Run 失败
- **THEN** SHALL NOT 自动启动重试

#### Scenario: 阶段 unknown

- **WHEN** 阶段 Run 为 `unknown`
- **THEN** StagedRun SHALL 为 `needs_reconcile`，UI SHALL 只给对账入口而无重试

### Requirement: 取消与结束语义

`POST /v1/staged-runs/:ref/cancel` SHALL 取消未开始阶段；`ended` SHALL 仅表示会话结束，不代表目标完成。

#### Scenario: 取消

- **WHEN** 用户取消
- **THEN** 未开始阶段 SHALL 为 `cancelled` 且不再启动
