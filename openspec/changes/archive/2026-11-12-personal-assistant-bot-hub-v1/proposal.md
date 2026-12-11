## Why

客户端要做 Grok Bot 式的 Bot 中心：新建 Bot、给每个 Bot 一份工作、和 Bot 一对一聊天、把几个 Bot 拉进群聊（编队）协作，并在会话里看到它的工作、交接、记忆更新和待批准事项。控制面目前只能投递消息并返回 queued 回执，没有会话记录，也不能新建或编辑 Bot。

## What Changes

- Bot 可选字段：`job`、`avatar_hue`、`revision`、`editable`、`last_message`。
- 新实体 `assistant.chat_message.v1`（Bot 会话与编队群聊共用）。
- 新路由：`POST /v1/bots`、`PATCH /v1/bots/{ref}`、`GET /v1/bot-chats/{bot_ref}/messages`、`GET|POST /v1/agent-teams/{ref}/messages`；`POST /v1/bot-chats/{bot_ref}/messages` 接收并保存 `body`。
- 新事件：`bot.created`、`bot.updated`、`chat.message_posted`。
- 编队派发、子 Run 派生、审批请求、改名等关键动作同步写入对应会话的事件消息。
- fake 模式下 FakeHermes 会在短延迟后以 Bot 身份回复一条文字消息；真实 HTTP 模式不合成回复。

## Impact

- 全部为可选字段、新路由与新事件，旧客户端不受影响。
- 不改变「queued/delivered ≠ 完成」「Run 终态不改写 Goal」等既有不变量。
