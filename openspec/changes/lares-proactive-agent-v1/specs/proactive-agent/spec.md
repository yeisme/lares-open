## ADDED Requirements

### Requirement: 意图契约 SHALL 校验六个执行前字段

`packages/contracts/src/proactive/intent-contract.ts` 的 `parseIntentContract` SHALL 要求 `goal`、`successCriteria`、`inScope`、`outOfScope`、`plannedSteps`、`assumptions` 六项，以及站点、Run、版本、状态、最小上下文、可空澄清问题和风险引用。目标、成功标准与排除范围 MUST 非空。每个计划步骤 SHALL 声明 `observe`、`prepare` 或 `side_effect`。确认写入由 `server/src/proactive/workflow-engine.ts` 进行版本校验。

#### Scenario: 拒绝缺少必填字段的契约

- **GIVEN** 一份可由 `parseIntentContract` 接受的契约
- **WHEN** 逐一删除六个字段之一，或令目标为空字符串、成功标准或排除范围成为空数组，再调用解析器
- **THEN** 解析 SHALL 返回 `ok: false`、`invalid_argument`，以及指向对应字段的 `issues[].fieldPath`

#### Scenario: 使用版本保护契约的排除范围

- **GIVEN** 同一 owner 有一份待确认的版本 1 契约
- **WHEN** 用 `expectedVersion: 1`、`decision: amend` 和新的 `outOfScope` 处置，再用版本 1 重试
- **THEN** 首次 SHALL 保存版本 2 和新排除范围，重试 SHALL 返回 `409 VERSION_CONFLICT`，版本保持为 2

### Requirement: 风险评估 SHALL 以四维评分分流并优先应用 Hard-Stop

`server/src/proactive/risk-evaluator.ts` SHALL 对 `uncertainty`、`errorImpact`、`irreversibility`、`externalImpact` 的 1–4 级评分求乘积，再算 `Math.round(((raw - 1) / 255) * 100)`。硬停原因集见 `packages/contracts/src/proactive/risk-engine.ts`。缺失动作声明 SHALL 使用 `side_effect` 与 `uncertainty=3`。

#### Scenario: 分值边界和澄清问题

- **GIVEN** 评估没有 Hard-Stop
- **WHEN** 输入 `0/15/16/39/40/69/70/100` 到 `decisionForScore`
- **THEN** 四档结果 SHALL 分别为 `auto_proceed`、`proceed_with_notice`、`soft_pause`、`hard_pause`，分界为 `16/40/70`
- **AND** 低分评估有澄清问题时，`canAutoProceed` SHALL 返回 false

#### Scenario: 任一 Hard-Stop 覆盖最低分

- **GIVEN** 四维均为 1
- **WHEN** 逐一传入 `external_send`、`destructive_mutation`、`financial_commit`、`prod_deploy_or_merge`、`sensitive_read`、`security_acl_change`、`irreversible_other` 中的一项
- **THEN** 评估 SHALL 保留分数 0 和命中的原因，并返回 `hard_pause`，`canAutoProceed` SHALL 返回 false

### Requirement: 七类检查点 SHALL 可打开并按七种受控处置写入

`packages/contracts/src/proactive/checkpoint.ts` SHALL 声明七类检查点 `branch_divergence`、`first_external_write`、`assumption_conflict`、`blast_radius_expansion`、`untrusted_instruction_detected`、`cost_budget_exceeded`、`verification_unprovable`，以及七种处置 `approve`、`reject`、`redirect`、`restrict_scope`、`rollback_step`、`defer`、`observe_only`。

#### Scenario: 打开及处置七类检查点

- **GIVEN** `workflow-engine.ts` 为任一类型打开检查点，且允许 `observe_only`、`defer`
- **WHEN** 读取打开记录，然后提交 `observe_only`，或对另一份打开记录提交 `defer`
- **THEN** 打开记录 SHALL 为 `open` 且 `resolution: null`，前一处置 SHALL 写入 `resolved` 并返回原 `continuationToken`，后一处置 SHALL 写入 `deferred` 并返回 `resumedContinuationToken: null`

#### Scenario: 权限按检查点处置白名单判断

- **GIVEN** 一份打开的检查点及非空 `allowedActions`
- **WHEN** 分别在独立记录上提交七种处置的允许与不允许组合，且为注入类检查点显式纳入 `approve`
- **THEN** 白名单内的普通处置 SHALL 记录 action、时间及提供的 note/scopePatch，白名单外 SHALL 返回 `409 action_not_allowed`，注入类的 `approve` SHALL 返回 `409 HARD_STOP`
- **AND** 被拒的检查点 SHALL 维持打开且无处置记录

### Requirement: 检查点和结果 SHALL 支持同 owner 的幂等回放

`workflow-engine.ts` SHALL 用 `resolutionId` 记录首次检查点处置。 `outcome-service.ts` SHALL 将报告提交和回滚的键分别置于 `outcome:` 与 `rollback:` 命名空间。

#### Scenario: 检查点返回丢失后重试原键

- **GIVEN** 同一 owner 已用某一 `resolutionId` 完成一个检查点
- **WHEN** 用原键重新提交，且重试备注已变
- **THEN** SHALL 返回原处置及原续接凭据，并保留一条 `checkpoint.resolved` 事件

#### Scenario: 报告提交用原键查询首次结果

- **GIVEN** `POST /v1/proactive/reports` 已用一个幂等键返回 201
- **WHEN** 同一 owner 用原键重试报告提交
- **THEN** SHALL 返回 200、`replayed: true` 与第一次的报告，并保留一条 `report.ready` 事件

### Requirement: 四类触发器 SHALL 校验八组必填治理字段

`packages/contracts/src/proactive/trigger.ts` 与 `TriggerScheduler.createOrUpdate` SHALL 支持 `time`、`event`、`state`、`user_behavior`。八组字段是 `condition`、`checkIntervalSec`、`dedupeRule`、`quietHours`、`stopCondition`、`maxRuns`、`retryPolicy`、`notifyPolicy`。

#### Scenario: 逐项校验治理字段

- **GIVEN** 四类各有一份包含八组字段的合法触发器
- **WHEN** 分别登记合法配置，并用解析器逐一检查删除任一治理字段后的配置
- **THEN** 合法配置 SHALL 被登记，缺字段时 MUST 返回 `invalid_argument` 及字段路径
- **AND** 小于 10 秒的检查频率、小于 60 秒的去重窗、超出 1–10000 的最大次数、超过 5 次的重试或短于 30 秒的退避 SHALL 被 schema 拒绝

### Requirement: 触发器 SHALL 在唤醒前经过风险判定

`server/src/proactive/trigger-scheduler.ts` SHALL 在返回 `fire` 前应用生命周期、退避、去重、静默时间及风险评估。实际派发 MUST 等待软停或硬停处置，以及适用的意图确认。当前 `fire` 是带候选 Run ID 的调度结果，见 Step 4 的接线验收。

#### Scenario: 硬停触发评估交还人工决定

- **GIVEN** 一个启用且未去重、未耗尽的触发器，处于普通可运行时段或 `urgent_hard_stop_only` 静默时段
- **WHEN** `evaluateEvent` 评估出 `hard_pause`
- **THEN** SHALL 打开 `first_external_write` 检查点，返回 `quiet_queued` 并保持 `runCount`
- **AND** 返回结果的 `runId` SHALL 指向检查点，且不返回 `fire`

#### Scenario: 次数封顶和事件去重

- **GIVEN** 一个具备去重窗口和最大运行次数的触发器
- **WHEN** 同键在窗口内重复到达，或者配置达到 `maxRuns` 后再收到新事件
- **THEN** 评估 SHALL 分别返回 `deduped` 或 `exhausted`，并且 SHALL 不增加运行次数

### Requirement: 结果报告 SHALL 明列七段证据、未完成项与不可撤销理由

`packages/contracts/src/proactive/outcome-report.ts` SHALL 要求 `doneItems`、`notDoneItems`、`sourcesAndTools`、`claims`、`verifications`、`pendingHumanDecisions`、`undoOrContinue` 七项及用量与生成时间。 `notDoneItems` 的每项 SHALL 标出原因。 `verifications[].passed: null` SHALL 保留未验证的语义。 `server/src/proactive/outcome-service.ts` SHALL 校验撤销说明。

#### Scenario: 完成需要保留证明

- **GIVEN** 一份具备七段结构的报告
- **WHEN** 已验证断言缺失 `evidenceRef`，或 `verified_complete` 仍含假设或待决策
- **THEN** `parseOutcomeReport` SHALL 返回 `invalid_argument`

#### Scenario: 结果显式说明未做与不可回滚的内容

- **GIVEN** 一份包含带原因的 `notDoneItems`，且 `canRollback: false` 的结果
- **WHEN** 用空白的 `rollbackPreview` 提交，再用非空的不可撤销原因提交
- **THEN** 首次 SHALL 返回 `400 invalid_argument`，完整提交 SHALL 保存未完成项及原因，请求撤销 SHALL 返回 `409 ROLLBACK_UNAVAILABLE`

### Requirement: HTTP 快照、资源与 SSE SHALL 按 owner 隔离

`server/src/http/server.ts` SHALL 将认证后的 owner 传给 `server/src/proactive/http-routes.ts`。HTTP 资源和游标 SHALL 在该 owner 的 `ProactiveStore` 中读取。

#### Scenario: A 可看到自己的资源，B 返回不存在或空

- **GIVEN** A 有一份已提交报告，B 的 store 为空
- **WHEN** A 和 B 分别用同一报告 ID 查询，B 再获取快照
- **THEN** A SHALL 收到 200 和对应报告，B SHALL 分别收到 `404 not_found` 和空 `recentReports`

#### Scenario: SSE 重放不跨 owner

- **GIVEN** A 和 B 分别有不同的主动 Agent 事件
- **WHEN** 两人各自请求 `GET /v1/proactive/events`，使用 `Accept: text/event-stream` 和自己的游标重放
- **THEN** 每个流 SHALL 仅发送该 owner 的事件，事件 ID SHALL 在同一 owner 内递增，超出其范围的游标 SHALL 返回 `410 cursor_expired`

### Requirement: 园区主动状态 SHALL 作为八态上的子签

`apps/web/src/pages/workbench/village/village-model.ts` SHALL 用独立 `station.proactive` 叠加已知检查点或待确认契约，维持 `packages/ui-kit/src/monitor.tsx` 的八态与图例颜色。检查点类型 SHALL 作为子签表达。

#### Scenario: 有检查点的站点保有底层状态

- **GIVEN** 园区里有一个原始状态为受阻的站点及其打开的 `first_external_write` 检查点
- **WHEN** `buildVillage` 合成园区并渲染站牌
- **THEN** 站点 SHALL 保持受阻主态并显示检查点子签，图例 SHALL 不增加检查点颜色类别

### Requirement: 提示词注入证据 SHALL 作为纯文本隔离

`apps/web/src/features/proactive/components/checkpoint-views/PromptInjectionView.tsx` SHALL 在 `<pre>` 中渲染外部内容的文本值。 `CheckpointPanel` SHALL 在 `untrusted_instruction_detected` 时过滤 `approve`。

#### Scenario: 显示带标记的外部证据

- **GIVEN** 一个打开的注入类检查点，证据中有 HTML 标记与链接文本，白名单包含 `approve`
- **WHEN** 渲染该检查点面板
- **THEN** `<pre>` 的文本 SHALL 保留原证据，证据中 SHALL 无可执行节点或生成的链接，面板 SHALL 无批准按钮
