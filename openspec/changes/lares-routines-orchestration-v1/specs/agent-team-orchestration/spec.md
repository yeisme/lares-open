## ADDED Requirements

### Requirement: 编排页 SHALL 显示分阶段执行的阶段进度

当编队存在 `StagedRun` 时，编排页 SHALL 显示按 `order` 排列的阶段进度（标题、角色、成员、状态、起止时间），对 `waiting_gate` 阶段显示批准 / 驳回，对 `failed` 阶段显示显式重试，对 `needs_reconcile` 显示对账横幅且不给重试，并提供取消；`DispatchForm` SHALL 提供默认未勾选的「按剧本分阶段执行」。

#### Scenario: 等待闸门

- **WHEN** 当前阶段为 `waiting_gate`
- **THEN** SHALL 显示闸门原因与批准 / 驳回按钮，批准走 `POST /v1/staged-runs/:ref/stages/:stage/gate`

#### Scenario: 需对账

- **WHEN** 阶段为 `needs_reconcile`
- **THEN** SHALL 显示对账横幅，SHALL NOT 显示重试

#### Scenario: 字段缺失

- **WHEN** 阶段缺少 `member_ref` 或 `handoff_ref`
- **THEN** SHALL 显示「未接入」，SHALL NOT 显示 0 或默认值

#### Scenario: 能力位关闭

- **WHEN** `staged_playbook_v1` 不为 true
- **THEN** SHALL 隐藏阶段进度与分阶段勾选
