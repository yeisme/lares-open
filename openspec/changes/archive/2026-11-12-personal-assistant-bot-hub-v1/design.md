# 设计：assistant.bot_hub.v1

## 能力

`GET /v1/capabilities` 增加：

```json
{ "features": { "bot_chat_history": true, "bot_create": true },
  "limits": { "max_bots": 50, "max_message_chars": 4000 } }
```

## Bot 可选字段（快照 `bots[]` 与 Bot 路由返回）

| 字段 | 说明 |
| --- | --- |
| `job` | `chief_of_staff \| inbox \| research \| archivist \| expenses \| scheduler \| custom`；客户端遇到未知值按 `custom` 显示 |
| `avatar_hue` | 0–359，控制面新建时按 bot_ref 稳定生成；种子 Bot 给固定值 |
| `revision` | 乐观锁，从 1 开始 |
| `editable` | 控制面新建的 Bot 为 `true`；外部会话权威（如终端持有的会话）为 `false` |
| `last_message` | `{ author_kind: user\|bot\|system, preview (≤140 字), at }`，会话为空时省略 |

新建的 Bot：`authority = product_run_facade`、`live_owner_state = idle`、`delivery_state = completed`（尚无投递）、`canonical_chat_ref = chat_<bot_ref>`。

## 实体 `assistant.chat_message.v1`

| 字段 | 说明 |
| --- | --- |
| `schema` | `assistant.chat_message.v1` |
| `message_ref` / `seq` | 身份与会话内单调序号（从 1 开始） |
| `thread` | `{ kind: 'bot', ref: bot_ref }` 或 `{ kind: 'team', ref: team_ref }` |
| `author` | `{ kind: 'user' \| 'bot' \| 'system', ref? }`（bot 时 ref=bot_ref） |
| `kind` | `text \| event` |
| `body` | 文字消息正文（≤ `max_message_chars`），或事件的一句人话摘要 |
| `event?` | `{ type, refs }`；`type`：`renamed \| job_changed \| memory_updated \| handoff \| run_started \| run_finished \| approval_requested \| subagent_spawned \| dispatched \| member_added \| member_removed \| paused \| resumed`；`refs` 可含 `run_ref`、`approval_ref`、`bot_ref`、`team_ref`、`goal_ref` |
| `delivery_state?` | 只出现在 user 消息：`queued \| delivered \| unknown \| permission_denied` |
| `created_at` | ISO 时间 |

客户端遇到未知 `event.type` 按通用事件行显示，不得推导为完成。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v1/bots` | `{ display_name, job, role_summary? }`，Idempotency-Key 必填；201 `{ bot, snapshot }`。名称为空 400 `invalid_argument`；超过 `max_bots` 409 `bot_limit_reached`；同键异载荷 409 `idempotency_conflict`，同键同载荷 200 返回原 Bot |
| PATCH | `/v1/bots/{ref}` | `{ display_name?, role_summary?, job? }`，If-Match=revision；不符 409 `revision_conflict`；`editable=false` 409 `permission_denied`；改名/改工作在 Bot 会话写一条 system 事件消息 |
| GET | `/v1/bot-chats/{bot_ref}/messages` | `?after_seq=&limit=`（默认 100，上限 200）；`{ messages, next_after_seq }` 按 seq 升序 |
| POST | `/v1/bot-chats/{bot_ref}/messages` | 新增 `body`（必填，去空白后非空，≤上限）；保存为 user 消息（delivery_state=queued），返回 `{ bot, message, snapshot }`。busy Bot 仍 409 `permission_denied` 且**不保存**消息 |
| GET | `/v1/agent-teams/{ref}/messages` | 群聊记录，同上分页 |
| POST | `/v1/agent-teams/{ref}/messages` | `{ body }`，Idempotency-Key 必填；保存为 user 消息并投递给 lead（delivery_state=queued）；编队 paused 时 409 `team_paused` 且不保存 |

所有新路由按 `X-User-Ref` 隔离，跨用户 404；写路由在 writer kill-switch 打开时 503 `writer_unavailable`；幂等重放不重复写消息。

## 与既有动作联动（写入会话事件消息）

- 编队 dispatch：群聊写 user 消息（brief）+ `dispatched` 事件（refs.run_ref、goal_ref）；lead Bot 会话写 `run_started`。
- 子 Run 派生：所在编队群聊（若有）写 `handoff` 事件（「正在询问 X…」，refs.bot_ref 为接手方或 run_ref）+ `subagent_spawned`。
- 成员增删、暂停/恢复：群聊写对应事件。
- Bot 改名、改工作：Bot 会话写 `renamed` / `job_changed`。

## fake 模式回复

`HERMES_MODE=fake` 时，用户消息保存后约 800ms，控制面以 Bot 身份追加一条 `text` 回复（确定性文案，如「收到，我先看一下……」），并把原 user 消息置为 `delivered`。编队群聊由 lead 回复。真实 HTTP 模式不合成回复，user 消息保持 queued，等待适配器回执。回复不改变任何 Run/Goal 状态。

## 事件

- `bot.created`、`bot.updated`：aggregate=bot_ref，correlation 含 `bot_ref`、`owner_ref`。
- `chat.message_posted`：aggregate=bot_ref 或 team_ref，correlation 含 `bot_ref` 或 `team_ref`、`owner_ref`；data：`{ message_ref, seq, thread_kind, author_kind, kind, preview }`（preview ≤140 字）。

## 种子会话

steward、archivist、research lead 三个 Bot 与两个编队各带若干消息：至少包含一次 `memory_updated`、一次 `handoff`、一次 `approval_requested`（refs.approval_ref 指向种子中待审批的 action intent）、一次 `run_started`。外部持有的 CLI Bot 无会话、`editable=false`。
