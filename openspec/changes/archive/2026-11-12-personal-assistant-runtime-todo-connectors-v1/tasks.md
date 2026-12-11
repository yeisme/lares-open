# Tasks

- [x] 1.1 [PHASE: BACKEND] 运行时注册表与四个驱动；Codex 默认关闭（`PA_RUNTIME_CODEX=1` 启用，`PA_CODEX_BIN` 指定命令）。
- [x] 1.2 [PHASE: BACKEND] 对话分发与线程命令：`GET|POST /v1/bot-chats/{thread}/commands`，危险命令 `confirm_digest`，结果贴成 `kind=command` 消息。
- [x] 1.3 [PHASE: BACKEND] 待办服务、路由、事件、快照 `todos[]`、锁屏遮蔽、持久化。
- [x] 1.4 [PHASE: BACKEND] 连接器探测、fake 测试消息与入站待办同步、连接器线程。
- [x] 1.5 [PHASE: BACKEND] 测试 `tests/{runtime,todos,connectors}.test.ts`；Verification：`bun run check`。
- [x] 1.6 [PHASE: BACKEND] 待办可选 `rank`（列内手动排序）：校验、存储、`null` 清除；`tests/todos.test.ts` 覆盖。
