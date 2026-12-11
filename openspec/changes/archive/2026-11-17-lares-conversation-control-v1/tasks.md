# 任务清单：lares-conversation-control-v1

> **Owner: `agent/lares`**。勾选只代表本地验证已通过；验证命令在 `agent/lares` 下执行。

## A. 服务端

- [x] **1.1 目标控制**：`Goal.paused_at`、`ControlPlane.updateGoal()`、`PATCH /v1/goals/:ref`；`tick` 跳过暂停目标。
  - 验证：`bun test server/tests/goal-control.test.ts`
- [x] **1.2 编队模式**：`AgentTeam.playbook_id` / `collaboration_mode`，`updateTeam` 校验；派活默认用编队剧本。
  - 验证：`bun test server/tests/team-playbook-mode.test.ts`
- [x] **1.3 改写 / 重答 / 分叉 / 旁问**：`ControlPlane.editMessage()`、`regenerateMessage()`、`forkThread()`、`sideChat()` 与 `/v1/bot-chats/:thread/...` 路由；车道 `turnRef` 与消息 ref 解耦。
  - 验证：`bun test server/tests/conversation-control.test.ts server/tests/interaction-lane-wiring.test.ts`
- [x] **1.4 能力位**：六个新位在 `capabilities()` 声明。

## B. 契约与客户端

- [x] **2.1** `@pa/contracts`：`GoalItem.paused_at`、`BotItem.forked_from`、`ChatMessage` 的 `retracted` / `edited_from`、`AgentTeamItem.playbook_id` / `collaboration_mode`、`SideChatAnswer`。
- [x] **2.2** 原 BFF 客户端：HTTP 与 mock 实现 `editMessage`、`regenerateMessage`、`forkThread`、`sideChat`、`updateGoal`、`listTeamPlaybooks`；编队模式走既有 `mutateAgentTeam({ op: 'update' })` 的 `playbook_id` / `collaboration_mode`。
  - 验证：`npx tsc -b tsconfig.json --pretty false`

## C. 前端

- [x] **3.1** 消息悬停菜单（改写 / 重答 / 分叉），按能力位禁用并说原因。
- [x] **3.2** 旁问抽屉（⌘;），顶部提示「不会写入主对话」。
- [x] **3.3** `GoalProgressRow` 接 `GoalControl`。
- [x] **3.4** 编队剧本 / 协作模式选择。
  - 验证：`cd apps/web && npx vitest run tests/unit/message-actions.test.ts tests/unit/side-chat.test.ts tests/unit/goal-row.test.tsx`

## D. 收尾

- [x] **4.1** `npx oxlint packages apps/web/src apps/web/tests`、`node scripts/check-ui-selectors.mjs`
- [x] **4.2** e2e `conversation-control.spec.ts`（不在 4238 端口跑）
- [x] **4.3** `openspec validate lares-conversation-control-v1 --strict --no-interactive`
