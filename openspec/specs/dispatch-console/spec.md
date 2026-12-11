# dispatch-console Specification

## Purpose
Define the behavioral contract and invariants for dispatch console in Lares, covering 首页是调度台，旧基地路由重定向; 收件箱按紧急程度排序且每项一步可处理; 运行中区分可能卡住且停止先确认; 派发推荐可用 Bot 且不派给不可用的 Bot.
## Requirements
### Requirement: 首页是调度台，旧基地路由重定向
根路由、`#/base` 与未知路由 MUST 重定向到 `#/dispatch`；`#/runs` MUST 重定向到 `#/dispatch?show=live`。客户端 MUST NOT 再包含基地舞台、角色工坊或 3D 资源加载。

#### Scenario: 打开旧书签
- **WHEN** 用户打开 `#/base`
- **THEN** 地址变为 `#/dispatch` 并渲染调度台

### Requirement: 收件箱按紧急程度排序且每项一步可处理
收件箱 MUST 按以下顺序排列：运行审批 → 动作意图 → 方案 → 对账 → 24 小时内失败 → 待你确认交付。每一行 MUST 提供一个就地动作或直接去处。

- 拒绝审批 MUST 填写理由。
- `unknown` / `reconcile_required` MUST 只提供「对账」，MUST NOT 渲染普通重试按钮。
- 「确认完成」MUST 只完成这条待办，并提示目标是否完成仍由用户判断。

#### Scenario: 状态不明的运行
- **WHEN** 某 Run 状态为 `unknown`
- **THEN** 收件箱出现对账行，只有「对账」按钮，没有「重试」
- **AND** 对账收敛后该行离开收件箱，结论出现在「最近结束」

#### Scenario: 拒绝需要理由
- **WHEN** 用户展开拒绝表单但理由为空
- **THEN** 「拒绝」按钮不可用

### Requirement: 运行中区分可能卡住且停止先确认
运行中 MUST 只列 `accepted`、`running`、`waiting_approval`。超过 10 分钟没有更新的 `running` MUST 标「可能卡住」并排在最前；`waiting_approval` MUST NOT 标为卡住。停止 MUST 先弹确认，取消 MUST NOT 发出写入。结束的运行 MUST 只显示「本次结束」或「已取消」，MUST NOT 显示目标完成。

#### Scenario: 取消停止
- **WHEN** 用户点「停止」后在确认框点「取消」
- **THEN** 运行仍在列表中

### Requirement: 派发推荐可用 Bot 且不派给不可用的 Bot
待派发队列 MUST 默认选中推荐 Bot：指派人可用则选它，否则选负载最低的可用 Bot。离线、外部 CLI 占用（`live_owner_state=busy`）、没有投递权限的 Bot MUST 不可选并显示原因；`active_gateway` MUST 视为可用。派发成功 MUST 显示「排队中」，MUST NOT 显示完成。

#### Scenario: 一键派发
- **WHEN** 用户在待派发行点「派发」
- **THEN** 提示「已派发给 X · 排队中」，该待办离开队列，运行中多出一条

### Requirement: 计数与 Bot 是可分享的筛选
计数按钮 MUST 写入 `?show=inbox|live|stale|free`，再点一次还原；点 Bot MUST 写入 `?bot=<ref>`，只显示与它有关的事项。筛选 MUST 只改变视图，MUST NOT 产生写入，也 MUST NOT 写入 localStorage。

#### Scenario: 只看某个 Bot
- **WHEN** 用户点 Bot 负载里的某个 Bot
- **THEN** 地址带 `bot=<ref>`，收件箱每行都属于该 Bot，「看全部」清除筛选

