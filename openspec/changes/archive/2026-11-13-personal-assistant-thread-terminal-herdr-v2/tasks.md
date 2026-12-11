# 任务清单

- [x] 1.1 [BACKEND] `lares-node` 增加 `terminal.resize`（`TIOCSWINSZ` + VT 重排 / `herdr` 适配）与 `terminal.attach` `history_lines` 历史回放。
- [x] 1.2 [BACKEND] `src/fleet/` 升级 `terminal-ws` 与 `service`：支持 `history` 首包、`resize` 帧、状态通知及 `POST /v1/fleet/threads/:ref/to-todo`、`capture-artifact`。
- [x] 1.3 [BACKEND] 新增 `src/presets.ts` 与 Herdr 工作区预设（`GET /v1/presets`、`POST /v1/presets/apply`、`POST /v1/todos/from-herdr`、`PA_SEED_PRESET`）。
- [x] 1.4 [BACKEND] 扩展 `src/artifacts.ts` 与 `src/core.ts`：`thread_ref`/`todo_ref`/`tags`/`collection` 过滤与 `PATCH /v1/artifacts/:ref`（`If-Match` + 脱敏 + `423`），Push 补充安全 `route`。
- [x] 1.5 [TEST] Go `node/` 测试、`bun test` 覆盖预设/终端 v2/资产关联与 PGlite 重启持久化，重建 `node/dist`（`VERSION=0.1.6`）。
