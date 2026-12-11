# 设计：runtime / todo / connector v1

## 能力

```json
{ "features": { "runtimes": true, "slash_commands": true, "todos": true, "connectors": true },
  "limits": { "max_todo_title_chars": 200, "max_todo_body_chars": 4000 } }
```

## `assistant.runtime.v1`

`GET /v1/runtimes` → `{ runtimes: RuntimeItem[] }`

| 字段 | 说明 |
| --- | --- |
| `runtime_ref` | `rt_hermes \| rt_codex \| rt_claude_code \| rt_fake` |
| `kind` | `hermes \| codex \| claude_code \| fake`；未知值客户端按不可用显示 |
| `state` | `ready \| disabled \| not_installed \| error \| unknown` |
| `detail?` | 给人看的一句话 |
| `available_commands` | 这个运行时自己的命令（不含控制面命令）；不可用时为空 |

驱动：

- `rt_hermes`：任务走 Hermes Runs；不接对话（`chat = false`），real 模式消息停在 queued，fake 模式由控制面合成回复。
- `rt_codex`：`PA_RUNTIME_CODEX=1` 才启用，首次使用时拉起 `codex app-server`（换行分隔 JSON-RPC：`initialize` → `initialized` → `model/list`）。每个控制面线程对应一个临时 Codex 线程（`thread/start`，`ephemeral`、`approvalPolicy = never`、`sandbox = read-only`）；一轮对话用 `turn/start` 收 `item/agentMessage/delta` 直到 `turn/completed`。超时（180s）或进程退出给 `unknown`，失败给 `rejected`。命令：`new`、`model`、`compact`（`thread/compact/start`）。进程状态变化发 `runtime.state_changed`。
- `rt_claude_code`：只探测命令是否存在；需要 ACP 适配器，状态 `disabled`，不列命令。
- `rt_fake`：只在 `HERMES_MODE=fake` 时 `ready`；命令 `new / compact / model / mode / plan / review / init`，结果带「（模拟）」。

Bot 可选 `runtime_ref`，未设置时投影为默认值（fake 模式 `rt_fake`，否则 `rt_hermes`）；`PATCH /v1/bots/{ref}` 可改，带 If-Match，未知值 400。

### `SlashCommand`

与 ACP `AvailableCommand` 同形并扩展：`{ name, description, input?: { hint }, scope: client | control_plane | runtime, runtime_ref?, danger? }`。

控制面命令（所有线程都有）：`help`、`clear`（`scope = client`，只在输入框生效）、`status`、`todo <标题>`、`goal <标题>`、`dispatch <要做的事>`、`artifacts`、`stop`、`stop-all`（`danger`）。运行时命令与控制面命令重名时以控制面为准。

### 线程命令

- 线程写法：`bot:<ref>`、`team:<ref>`；不带前缀按 Bot。跨用户 404。
- `GET /v1/bot-chats/{thread}/commands` → `{ thread, runtime_ref, commands }`。
- `POST /v1/bot-chats/{thread}/commands`，body `{ name, args?, confirm_digest? }`，必须带 Idempotency-Key：
  - 同 key 同内容重放返回原结果（`replayed: true`），内容不同 409 `idempotency_conflict`；
  - 危险命令未带正确摘要：`{ status: 'needs_confirmation', confirm_digest, notice }`，不执行；
  - 其余：`{ replayed, outcome: { status: accepted | done | rejected | unknown, message, run_ref? }, message: ChatMessage }`。未知命令与 `client` 命令给 `rejected`。
- 执行结果贴进线程：`author.kind = system`、`kind = command`、`command: { name, args?, status, run_ref? }`；同时发 `chat.command_executed`。
- `/dispatch` 在 Bot 线程上新建一条指派给该 Bot 的待办并派发；在编队线程上指派给编队。`/stop-all` 逐条停止并逐条给结果，任一条状态不明则整体 `unknown`。

## `assistant.todo.v1`

| 字段 | 说明 |
| --- | --- |
| `todo_ref` / `owner_ref` / `revision` | 身份与乐观并发 |
| `kind` | `task \| note`（白板便签用 `note`，不可派发） |
| `title` / `body?` | ≤200 / ≤4000；锁屏时 `body` 去掉并给 `body_redacted: true` |
| `status` | `open \| doing \| blocked \| done \| cancelled \| unknown` |
| `priority` | `p0..p3`，默认 `p2` |
| `due_at?` / `assignee?: { kind: bot \| team \| me, ref? }` / `goal_ref?` / `run_ref?` | |
| `review_needed?` / `status_note?` | Run 结束待你确认；给人看的状态说明 |
| `artifact_refs[]` / `blocked_by[]` / `board_pos?: { x, y, lane? }` | 白板与依赖 |
| `source` / `connector_ref?` | `manual \| bot \| connector` |

路由：

- `GET /v1/todos?status=&assignee=kind:ref`；`POST /v1/todos`（Idempotency-Key 必填，201；重放 200）。
- `GET|PATCH|DELETE /v1/todos/{ref}`：PATCH、DELETE 缺 If-Match 428 `precondition_required`，不一致 409 `revision_conflict`（`recovery = fetch_latest_and_repreview`）。删除时从其它待办的 `blocked_by` 里移除。
- `POST /v1/todos/{ref}/{start|done|reopen|cancel}`：If-Match 可选；起点不合法 409 `invalid_transition`；`unknown` 一律 409 `reconcile_required`。
- `POST /v1/todos/{ref}/dispatch`（Idempotency-Key 必填，202）：只有 `task`，指派给 Bot 或编队（否则 409 `assignee_required`），状态 `open` 或 `blocked`。目标取待办自带的、编队的，都没有就新建「待办：标题」目标（完成要人确认）。

Run 状态 → 待办：`accepted / running` → doing；`waiting_approval` → blocked；`failed / permission_denied` → blocked；`unknown / reconcile_required` → unknown；`completed / cancelled` → doing + `review_needed`。**从不**自动 done。

快照 `todos[]`：未结束的全部 + 最近 50 条已结束。事件 `todo.created / todo.updated / todo.deleted`，correlation `{ todo_ref, owner_ref, run_ref? }`。

## `assistant.connector.v1`

| 字段 | 说明 |
| --- | --- |
| `connector_ref` | `cn_hermes_<platform>`、`cn_openclaw`、`cn_fake_feishu` |
| `platform` / `display_name` / `driver` | `driver = hermes_gateway \| openclaw \| fake` |
| `state` | `connected \| disconnected \| not_configured \| not_installed \| error \| unknown` |
| `detail?` / `account_label?` / `last_seen_at?` | |
| `capabilities` | `{ inbound, send, todo_sync }` |
| `setup_hint?` | 给人看的终端命令，客户端只展示、可复制，不代执行 |

- Hermes：只读 `HERMES_HOME/gateway_state.json`（默认在用户家目录的 `.hermes/` 下）；缺失或读不懂 → 飞书 `unknown`；网关进程不在时「已连接」降为 `unknown`；`api_server` 不算连接器。
- OpenClaw：只探测命令是否存在；未接 channel 列表前不声明能力。
- fake：只在 `HERMES_MODE=fake` 时出现，带一段开场记录。
- `GET /v1/connectors`；`POST /v1/connectors/{ref}/probe`（只读，状态变化发 `connector.state_changed`）。
- `POST /v1/connectors/{ref}/test-message`：非 fake 403 `permission_denied`（`recovery = owner_authorization_required`）；fake 需 Idempotency-Key。
- `POST /v1/connectors/{ref}/simulate-inbound`（仅 fake）：入站以「待办：」或「TODO:」开头时生成 `source = connector` 的待办，按 key 幂等。
- 消息：`GET /v1/connectors/{ref}/messages` 或 `GET /v1/bot-chats/connector:{ref}/messages`；线程 `kind = connector`，入站作者 `author.kind = external`；按用户隔离。
