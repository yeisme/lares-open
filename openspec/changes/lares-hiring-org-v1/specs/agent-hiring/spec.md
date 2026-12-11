## ADDED Requirements

### Requirement: 招聘候选人 SHALL 支持岗位模板、幂等创建与完整雇佣生命周期

系统 MUST 提供内置单人公司岗位模板（`GET /v1/hiring/roles`），并允许 owner 通过 `POST /v1/hiring/candidates` 创建候选人（含 `role_id`、`job_description`、`runtime_adapter_ref`、`proposed_budget` 与 `Idempotency-Key`）。候选人状态 MUST 严格遵循 `candidate -> trialing -> trial_passed | trial_failed -> hired | rejected`，已录用员工 MUST 支持 `active -> paused | archived`（解雇/归档）且保留历史产物与审计轨迹。

#### Scenario: 幂等创建候选人
- **WHEN** 同一 owner 以相同 `Idempotency-Key` 与相同请求体重复提交 `POST /v1/hiring/candidates`
- **THEN** 系统 SHALL 返回 200 与原候选人投影，SHALL NOT 创建重复候选人；若同键不同体，SHALL 返回 409 `idempotency_conflict`

#### Scenario: 跨 owner 隔离
- **WHEN** owner B 访问或操作 owner A 的候选人或试跑记录
- **THEN** 系统 SHALL 返回 404 且不泄露候选人存在性

### Requirement: 面试试跑（Trial Run）SHALL 在只读或沙箱边界内执行并产出成本与证据回执

`POST /v1/hiring/candidates/:ref/trial` MUST 以受限策略（默认只读工作区、禁止外部写操作、带硬超时与单次预算上限）通过 `RunKernel` 执行样题任务，并在结束后生成不可变 `TrialReceipt`（包含样题产出摘要、耗时、估算 Token/Run 成本与是否触发风险拦截）。

#### Scenario: 试跑命中外写动作
- **WHEN** 候选人在面试试跑中尝试写入外部系统或修改非沙箱文件
- **THEN** 系统 SHALL 由 Proactive Hard-Stop 阻断该动作并记入 `TrialReceipt.risk_flags`，SHALL NOT 产生外部副作用

#### Scenario: 试跑结果未知不自动重试
- **WHEN** 试跑底层执行器断连导致 Run 进入 `unknown`
- **THEN** 候选人试跑状态 SHALL 标记为 `reconcile_required`，SHALL NOT 自动重跑试跑任务

### Requirement: 正式录用 SHALL 原子绑定 Bot 档案、预算上限与汇报线

`POST /v1/hiring/candidates/:ref/hire` MUST 校验候选人归属当前 owner、汇报上级（若提供）有效且无环，并在同一逻辑事务中创建/激活对应 Bot、写入初始预算上限（接入 `BudgetService`）与汇报关系；录用成功后候选人状态变为 `hired` 且不可重复录用。

#### Scenario: 预算未通过校验拒绝录用
- **WHEN** 录用请求中的预算上限为负数或超过 owner 允许上限
- **THEN** 系统 SHALL 返回 400 且不创建 Bot 或修改预算表

#### Scenario: 员工解雇保留历史资产
- **WHEN** owner 将已录用员工状态转为 `archived`
- **THEN** 系统 SHALL 暂停其关联的所有自动化 Routine 触发，同时 SHALL 保留其历史 Run、Receipt 与产出 Artifacts 供只读查阅
