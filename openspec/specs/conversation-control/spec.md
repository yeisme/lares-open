# conversation-control Specification

## Purpose
Define the behavioral contract and invariants for conversation control in Lares, covering The latest queued user message SHALL be editable without breaking lane order; A bot reply SHALL be regenerable only when the thread is idle; Bot threads SHALL be forkable into a new bot; Side chat SHALL never write to the main thread.
## Requirements
### Requirement: The latest queued user message SHALL be editable without breaking lane order
系统 SHALL 提供 `POST /v1/bot-chats/:thread/messages/:message_ref/edit`，请求体为 `{ body, expected_seq? }` 并要求 `Idempotency-Key`。只有线程里最后一条用户文字消息、且其车道轮次仍为 `queued` 时 SHALL 允许改写；改写 SHALL 取消旧轮次、把旧消息标记为 `retracted`，并以新消息重新入队分发。

#### Scenario: 改写还在排队的消息
- **WHEN** 线程车道正忙，用户发出的最后一条消息仍在排队，客户端以新的正文调用 edit
- **THEN** 服务 SHALL 返回新消息，新消息带 `edited_from` 指向旧消息
- **AND** 旧消息 SHALL 带 `retracted.replaced_at`，且旧轮次 SHALL 不再被分发

#### Scenario: 已被认领的消息不能改写
- **WHEN** 目标消息的轮次已被车道认领或已结算
- **THEN** 服务 SHALL 返回 `409 message_already_dispatched`，不修改任何消息

#### Scenario: 同一幂等键换了正文
- **WHEN** 客户端用同一 `Idempotency-Key` 提交不同的改写正文
- **THEN** 服务 SHALL 返回 `409 idempotency_conflict`

### Requirement: A bot reply SHALL be regenerable only when the thread is idle
系统 SHALL 提供 `POST /v1/bot-chats/:thread/messages/:message_ref/regenerate`。目标 SHALL 是 Bot 的文字消息；线程车道空闲且没有活跃 Run 时，服务 SHALL 撤回该回复并把它之前最近一条用户消息作为新轮次重新分发，返回 `202` 与 `turn_ref`。

#### Scenario: 空闲时重答
- **WHEN** 线程空闲，客户端对最后一条 Bot 回复调用 regenerate
- **THEN** 该回复 SHALL 带 `retracted`，且线程 SHALL 很快出现一条新的 Bot 回复

#### Scenario: 有活跃 Run 时拒绝
- **WHEN** 线程车道忙或有活跃 Run
- **THEN** 服务 SHALL 返回 `409 run_active`，不撤回任何消息

### Requirement: Bot threads SHALL be forkable into a new bot
系统 SHALL 提供 `POST /v1/bot-chats/:thread/fork`，请求体 `{ from_message_ref, display_name? }`。v1 只支持 Bot 线程；服务 SHALL 新建一个 Bot，复制原 Bot 的职责、工种、运行时与外观，复制截至 `from_message_ref` 的文字消息，并在新 Bot 上记录 `forked_from`。

#### Scenario: 从某条消息分叉
- **WHEN** 客户端对 Bot 线程的一条消息调用 fork
- **THEN** 返回的新 Bot SHALL 带 `forked_from.bot_ref` 与 `forked_from.message_ref`
- **AND** 新线程 SHALL 只包含截至该消息的文字消息，原线程 SHALL 不变

#### Scenario: 编队线程不支持分叉
- **WHEN** 客户端对 `team:<ref>` 调用 fork
- **THEN** 服务 SHALL 返回 `400 unsupported_thread_kind`

### Requirement: Side chat SHALL never write to the main thread
系统 SHALL 提供 `POST /v1/bot-chats/:thread/side-chat`，请求体 `{ question }`。答案 SHALL 只存在带 TTL 的旁问存储中，SHALL NOT 写入 `chatMessages`、SHALL NOT 产生记忆候选、SHALL NOT 进入持久化快照。没有可用运行时 SHALL 返回 `503 runtime_unavailable`。

#### Scenario: 旁问不落盘
- **WHEN** 客户端发起旁问并拿到答案
- **THEN** 线程消息条数 SHALL 不变，持久化快照 SHALL 不含该答案

#### Scenario: 运行时不可用
- **WHEN** 线程没有 fake 模式也没有就绪的对话运行时
- **THEN** 服务 SHALL 返回 `503 runtime_unavailable`，不伪造答复

### Requirement: Goals SHALL be pausable and their criteria editable with optimistic concurrency
系统 SHALL 提供 `PATCH /v1/goals/:ref`，请求体 `{ status?: 'paused'|'active', success_criteria?, expected_revision? }`，并接受 `If-Match`。暂停的目标 SHALL 不再被 `tick` 推进；已完成或已取消的目标 SHALL 不能暂停或继续。

#### Scenario: 暂停后 tick 不推进
- **WHEN** 客户端暂停一个目标后触发 `tick`
- **THEN** 该目标 SHALL 带 `paused_at`，且 `tick` SHALL 不为它启动 Run

#### Scenario: 版本冲突
- **WHEN** 客户端提交的 `expected_revision` 与当前 `revision` 不一致
- **THEN** 服务 SHALL 返回 `409 revision_conflict`

### Requirement: Teams SHALL carry a default playbook and collaboration mode
`PATCH /v1/agent-teams/:ref` SHALL 接受 `playbook_id` 与 `collaboration_mode`。`playbook_id` SHALL 是 `listPlaybooks()` 中的剧本，空字符串表示清除；`collaboration_mode` SHALL 是 `sequential`、`parallel` 或 `review_loop` 之一。

#### Scenario: 设置未知剧本
- **WHEN** 客户端提交不存在的 `playbook_id` 或未知的 `collaboration_mode`
- **THEN** 服务 SHALL 返回 `400 invalid_argument`，编队不变

#### Scenario: 能力位声明
- **WHEN** 客户端读取 `GET /v1/capabilities`
- **THEN** `features` SHALL 声明 `message_edit_v1`、`message_regenerate_v1`、`thread_fork_v1`、`side_chat_v1`、`goal_control_v1`、`team_playbook_mode_v1`

