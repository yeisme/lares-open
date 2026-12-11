# Tasks

- [x] 1.1 [PHASE: BACKEND] 类型与 Store：Bot 可选字段、ChatMessage、会话存储与 seq；capabilities 声明 features/limits。
- [x] 1.2 [PHASE: BACKEND] 路由：POST/PATCH bots、Bot 与编队会话 GET/POST；幂等、If-Match、跨用户 404、kill-switch。
- [x] 1.3 [PHASE: BACKEND] 联动：dispatch / subagent / 成员 / 暂停恢复 / 改名写事件消息；`chat.message_posted`、`bot.created`、`bot.updated` 事件。
- [x] 1.4 [PHASE: BACKEND] fake 模式回复与种子会话。
- [x] 1.5 [PHASE: BACKEND] 测试 `tests/bot-hub.test.ts` 与 http 路由覆盖；Verification：`bun run check && bun run verify`。
