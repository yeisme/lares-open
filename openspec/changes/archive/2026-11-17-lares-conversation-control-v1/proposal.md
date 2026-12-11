# lares-conversation-control-v1：对话内驾驭（改写、重答、分叉、旁问、目标控制、编队模式）

- **Owner**: `agent/lares`
- **Status**: Proposed

## Why

前端已经能在会话里排队、插话、就地审批，但对「已经发出去的话」和「挂着的目标」仍然只能看不能改：用户发错一句只能再发一句纠正，Bot 回得不好只能重新问，想换个思路只能新建 Bot 从头聊，想顺口问一句又会污染主对话和记忆候选。目标行里的暂停 / 改完成标准按钮现在只能禁用并写「后端暂不支持」，编队也没法选协作剧本。参考 Zed / Claude Code 桌面端 / Sculptor / Codex / LobeHub 的做法，这些都是对话类 Agent 产品的基本驾驭能力。

服务端已经具备每线程交互车道（`interactionLanes`）、`ChatMessage.retracted`、`mutationIdempotency` 与团队剧本目录（`team-playbooks.ts`），本变更只在这些既有原语上补齐入口，不新造队列或持久化格式。

## What Changes

- `POST /v1/bot-chats/:thread/messages/:message_ref/edit`：只允许改写线程里最后一条、尚未被车道认领的用户消息；旧消息标记 `retracted`，新消息入队并分发。
- `POST /v1/bot-chats/:thread/messages/:message_ref/regenerate`：车道空闲且没有活跃 Run 时，撤回这条 Bot 回复并把它之前那条用户消息重新分发一轮。
- `POST /v1/bot-chats/:thread/fork`：v1 只支持 Bot 线程；克隆 Bot（名称、职责、运行时、外观），复制截至指定消息的对话，新 Bot 带 `forked_from`。
- `POST /v1/bot-chats/:thread/side-chat`：旁问一句，答案只存在独立的 `sideChats` 映射（带 TTL），不写 `chatMessages`、不进记忆候选；没有可用运行时返回 `503 runtime_unavailable`。
- `PATCH /v1/goals/:ref`：`status: paused|active`、`success_criteria`，以 `If-Match` / `expected_revision` 做乐观并发；暂停的目标不再被 `tick` 推进。
- `PATCH /v1/agent-teams/:ref` 增加 `playbook_id`（必须是 `listPlaybooks()` 里的）与 `collaboration_mode: sequential|parallel|review_loop`。
- 能力位：`message_edit_v1`、`message_regenerate_v1`、`thread_fork_v1`、`side_chat_v1`、`goal_control_v1`、`team_playbook_mode_v1`。
- `@pa/contracts` / 原 BFF 客户端（HTTP + mock）与前端入口：消息悬停菜单、旁问抽屉（⌘;）、目标行控制、编队模式选择。

## Scope

所有写入都要求 `Idempotency-Key`；同键异载荷返回 `409 idempotency_conflict`。线程标识沿用 `bot:<ref>` / `team:<ref>`。新字段（`retracted`、`forked_from`、`paused_at`、`playbook_id`、`collaboration_mode`）随既有快照持久化（文件 / PGlite）一起落盘，不新增表。

## Non-Goals

- 不做服务端排队消息的跨设备同步；前端暂存队列仍是本机的。
- 不做编队辩论模式、不做「从目标自动组队」。
- 不支持编队线程分叉；不支持改写已经被认领或已完成的消息（那会让运行时上下文与可见历史不一致）。
- 旁问不调用付费真实模型做测试；测试只用 fake / 注入的运行时。
- 设定（基因 / 章程）的版本历史不在本片。

## Success Criteria

- 六个能力位在 `GET /v1/capabilities` 声明为 `true`，前端按位禁用并说原因。
- `server/tests/conversation-control.test.ts`、`goal-control.test.ts`、`team-playbook-mode.test.ts` 通过，覆盖幂等重放、每条 409 路径、旁问不落盘。
- `openspec validate lares-conversation-control-v1 --strict --no-interactive` 通过。
- 前端单测与 e2e 覆盖消息菜单、旁问抽屉、目标行控制。
