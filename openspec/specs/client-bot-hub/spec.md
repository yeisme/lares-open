# bot-hub Specification

## Purpose
Define the behavioral contract and invariants for client bot hub in Lares, covering 会话内容必须来自控制面且不乐观追加; 会话事件不得越权推导完成或给出重试; 输入条必须在不可写时禁用并说明原因; 未声明会话能力时必须阻断.
## Requirements
### Requirement: 会话内容必须来自控制面且不乐观追加
客户端 MUST 只通过会话读取接口展示消息。发消息 MUST 带 `Idempotency-Key`，MUST NOT 在服务端确认前把消息追加到会话；`chat.*` 事件 MUST 只触发重拉。

#### Scenario: 发出一条消息
- **WHEN** 用户在 Bot 会话里发送一条消息
- **THEN** 请求带幂等键，输入框在成功后清空
- **AND** 会话重拉后才出现这条消息，Bot 回复同样经重拉出现

### Requirement: 会话事件不得越权推导完成或给出重试
会话里的 Run 卡 MUST 只显示「本次结束」并注明不等于目标完成；投递 `queued` MUST NOT 显示为完成；`unknown` Run MUST 只提供单步对账，MUST NOT 出现普通重试按钮。

#### Scenario: 会话里出现已结束的 Run
- **WHEN** 会话包含 `run_finished` 事件，对应 Run 为 `completed`
- **THEN** Run 卡显示「本次结束」与「Run 结束不等于目标完成」
- **AND** 页面没有「目标已完成」与重试按钮

### Requirement: 输入条必须在不可写时禁用并说明原因
当设备锁屏、写入开关关闭、Bot 忙碌或编队未处于 active 时，输入条 MUST 禁用并显示原因。

#### Scenario: 编队已暂停
- **WHEN** 用户在电脑面板暂停群聊所属编队
- **THEN** 输入条禁用并显示「编队已暂停，恢复后才能在群里发言」

### Requirement: 未声明会话能力时必须阻断
当 `features.bot_chat_history` 未声明时，会话区 MUST 显示「会话记录未由控制面声明」，MUST NOT 渲染输入条或演示会话；当 `features.bot_create` 未声明时，新建 Bot MUST 禁用。

#### Scenario: 连接旧控制面
- **WHEN** 能力探针没有 `bot_chat_history` 与 `bot_create`
- **THEN** 会话区显示阻断说明，没有输入条，新建按钮禁用

### Requirement: Bot 编辑必须带版本
编辑 Bot MUST 带 `If-Match`（Bot revision）与 `Idempotency-Key`，并以返回快照落地；改名 MUST 在会话中留下事件记录。

#### Scenario: 改名
- **WHEN** 用户把 Bot 改名并保存
- **THEN** PATCH 请求带 If-Match 与幂等键
- **AND** 会话标题更新，会话里出现改名事件行

