# Lares Run Kernel v1

## Why

`lares-control-plane-application-v1` 已冻结 Application Command、Canonical Result、幂等和 reconcile 的入口合同；`lares-execution-spine-v1` 已冻结 Run 事件、Receipt 和执行器隔离的产品约束。本 change 把这些约束收束成一个可实现的 Run 内核：Run 的状态只能由控制面依据有证据的事件推进，外部效果不确定时必须保持 `unknown`，而不是通过重放或猜测恢复。

当前最容易产生分歧的地方是：Run 状态、事件游标、ExecutionReceipt、外部调用回执和 Goal 证据可能由不同路径分别写入；Herdr 断连也可能被误判为 Run 失败；旧 repository 的 aggregate 与新 event/outbox 存储还没有明确 port 和迁移顺序。本 change 冻结这些边界，供后续实现分阶段落地。

## What Changes

1. 定义 `RunLifecycle` 状态机、合法转换、版本/fencing、终态和 `unknown` 语义。
2. 定义 `EventSpine` 的 owner-scoped 顺序、去重、来源优先级、gap 事件和只存元数据规则。
3. 定义 `ReceiptGate`：只有控制面复核的 `ExecutionReceipt` 才能把 Run/brief 交付视为可验收，Run 完成不自动完成 Goal。
4. 定义 `Reconcile` port 和恢复流程；`unknown` 不重放，只有可证明未执行时才产生新 command。
5. 定义 repository port、事务边界、旧 aggregate/snapshot 到 canonical state 的 additive migration 与 rollback 策略。
6. 固定测试矩阵和后续实现验收命令；本阶段只冻结规格，不落地实现。

## Dependencies

- `lares-control-plane-application-v1`：复用 `ApplicationCommand`、`CanonicalResult`、owner scope、idempotency 和错误恢复合同。
- `lares-execution-spine-v1`：复用 `assistant.run_event.v1`、`ExecutionReceipt`、Herdr gap、WorktreeLease 和 `UsageEntry` 语义。
- `personal-assistant-control-plane-v1` 及既有 Goal、ProductRun、Approval、ExecutionReceipt、Event repository 合同。

依赖 change 必须先完成合同评审；实现可以按 repository adapter 的兼容层并行准备，但不得绕过本 change 的状态和恢复规则。

## Scope

- 控制面 Run aggregate、生命周期转换、事件 spine、Receipt gate、reconcile service/port。
- owner-scoped repository port、事务/并发版本、event/outbox 投影和历史数据迁移策略。
- 与 Goal、Approval、WorktreeLease、Canonical Result 的连接点。
- 文档、fixture、contract/integration/failure-injection 验收设计。

## Non-goals

- 本阶段不修改 `src/`、`tests/`、`package.json`、任何配置或数据库，不新增运行时实现。
- 不重新设计 Goal 领域状态、WorktreeLease、Approval tier 或外部执行器协议。
- 不把 Herdr socket 当作 Run 状态机；不以 transcript 或最后一句文本替代 Receipt。
- 不自动重放 `unknown` command，不把 unknown 成本/效果折算为零或失败。
- 不新增远端遥测、provider、凭据存储或客户端 owner。

## Owner and boundary

`agent/personal-assistant` 是 Run canonical state、repository port、migration runner 和 evidence 的 owner。执行器、Herdr、provider 只提供受控事实；`client/personal-assistant` 只消费 Run projection/events。所有跨 owner 资源查询继续使用 not-found 语义。

## Compatibility and rollback

采用 additive repository schema、双读 shadow comparison、按 action/Run 类型切换。旧 `ProductRun` snapshot 先作为只读输入，写入 canonical lifecycle/event/receipt 表后再由 projection 兼容旧响应；迁移冲突或证据不足时停在 `reconcile_required`，不得覆盖较新 revision。回滚只关闭 dispatcher/投影 flag，保留已写入的 canonical revision、event 和 unknown 记录，不删除或重放 outbox。

## Stage boundary

本阶段只冻结规格和可验证验收标准。后续实现必须先完成 port/fixture，再逐步接入 repository、event spine、receipt gate 与 reconcile；在实现阶段运行文档中列出的项目命令，但本次只运行三个 `openspec validate`。
