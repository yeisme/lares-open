# 设计：lares-conversation-control-v1

## 1. 改写（edit）

改写只在「可见历史与运行时上下文仍然一致」时成立：目标消息必须是线程里最后一条 `author.kind === 'user'` 的文字消息，且它的车道轮次仍是 `queued`（还没被 `claim`）。满足时：

1. `interactionLanes.cancel(key, message_ref)` 取消旧轮次，删除 `interactionTurns` 里的上下文；
2. 旧消息写 `retracted: { original_preview, replaced_at }`，并发 `chat.message_retracted` 事件；
3. 以新 `message_ref` 走与 `sendBotMessage` / `sendTeamMessage` 相同的入队 → `postChat` → `registerInteractionMessage` → `dispatchTurn` 路径；新消息带 `edited_from: <旧 ref>`。

不满足时返回 `409 message_already_dispatched`（轮次已被认领或已结算）或 `409 not_latest_user_message`。前端也可传 `expected_seq`：线程最新 `seq` 不等于它时返回 `409 thread_changed`，避免在别的设备刚发了新消息后误改。

## 2. 重答（regenerate）

目标必须是 Bot 发的文字消息，且它之前最近一条用户文字消息存在。线程车道必须空闲（`state === 'idle'`），且 `activeRunsOf(thread)` 为空，否则 `409 run_active`。撤回该回复（`retracted`），然后为原用户消息新建一个车道轮次 `turn_ref = id('turn')` 重新分发。

为此 `registerInteractionMessage` / `dispatchTurn` 增加可选的 `turnRef` 参数（默认仍是 `message.message_ref`），分发比较的是轮次 ref 而不是消息 ref。原用户消息的 `delivery_state` 改回 `queued`，由既有回复路径再置为 `delivered`。返回 `202 { turn_ref, retracted_message_ref }`。

## 3. 分叉（fork）

候选方案：

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| 克隆 Bot（选用） | 新建一个 Bot，复制名称（加「分叉」）、职责、工种、运行时、外观，复制截至 `from_message_ref` 的消息 | 复用现有「一个 Bot 一条会话」模型，列表、快照、权限、推送都不用改；代价是 Bot 数量上限会被占用 |
| 线程分支键 | 同一 Bot 下多条会话 `bot:<ref>#<branch>` | 要改 `chatMessages` 键、快照、未读、推送、所有前端路由，范围过大 |

复制的消息重新编号 `seq`，`delivery_state` 统一为 `delivered`（它们已经是历史），事件消息不复制。新 Bot 带 `forked_from: { bot_ref, message_ref, at }`，前端据此显示「分叉自…」标记并可筛选。记忆、待办、Run 不复制。受 `MAX_BOTS` 约束，超出返回 `409 bot_limit_reached`。

## 4. 旁问（side chat）

旁问不经过车道，也不写 `chatMessages`、不触发 `planBotReply`、不产生记忆候选。答案写进 `sideChats: Map<owner, SideChatAnswer[]>`，单 owner 最多 20 条，30 分钟后过期，进程重启即丢失（这是有意的，不持久化）。

- fake 模式（`fakeReplyDelayMs !== null`）：同步给出标记 `source: 'fake'` 的合成答复；
- 线程运行时 `chat && sendTurn` 且 `probe().state === 'ready'`：用独立的 `threadKey = side:<kind>:<ref>:<id>` 调一次 `sendTurn`，附带最近 6 轮对话的摘要作为上下文；
- 其它情况：`503 runtime_unavailable`，不伪造答复。

运行时返回 `unknown` / `rejected` 时答案状态如实标注，不重试。

## 5. 目标控制

`Goal` 增加 `paused_at?: string`。暂停：`status = 'waiting'`、`paused_at = now`；继续：清掉 `paused_at`、`status = 'active'`、`next_check_at = now`。`tick` 跳过有 `paused_at` 的目标。已完成 / 已取消的目标不能暂停或继续（`409 goal_closed`）。`success_criteria` 修改后 `digest` 重新计算。并发控制沿用团队的写法：`If-Match` 或 `expected_revision` 不等于当前 `revision` 时 `409 revision_conflict`。

## 6. 编队协作模式

`AgentTeam` 增加 `playbook_id?: string` 与 `collaboration_mode?: 'sequential'|'parallel'|'review_loop'`。`playbook_id` 必须在 `listPlaybooks()` 中，传空字符串表示清除。编队派活（`dispatchTeam`）在调用方未显式给 `playbook_id` 时使用编队默认剧本。`collaboration_mode` 本片只做持久化与投影，供前端展示与后续调度读取，不改变现有派活顺序。

## 7. 前端

- 能力位读取沿用 `useOptionalWorkbench()` 模式：工作台里能力位未声明即禁用并说原因，独立使用时放行。
- 消息悬停菜单：改写只出现在最后一条用户消息上；重答只出现在 Bot 文字消息上；分叉在 Bot 线程的任意文字消息上，成功后跳到新 Bot。
- 旁问抽屉 ⌘; 打开，顶部写「不会写入主对话」。
- `GoalProgressRow` 拿到 `GoalControl`，按 `goal_control_v1` 放开按钮。
- 编队设置里加剧本 / 协作模式选择，读 `GET /v1/agent-teams/playbooks`。
- mock transport 内存实现全部六个接口，旁问答复标注「演示数据」。
