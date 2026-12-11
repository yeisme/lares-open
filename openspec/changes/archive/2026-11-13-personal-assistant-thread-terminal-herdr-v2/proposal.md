# personal-assistant-thread-terminal-herdr-v2：Thread/终端全栈升级、Herdr 预设与资产闭环

## 背景与问题
1. 当前 `lares-node` / `terminal-ws` 仅支持固定尺寸可见屏推送，缺少 PTY `cols×rows` 自适应与 `recent` 历史回放，刚打开终端抽屉时看不到上方上下文。
2. `PGlite` / `PostgreSQL` 冷启动后工作区业务数据为空，`/tasks` 与 `#/assets` 没有预设入口与 Herdr 研发任务模型。
3. 线程输出尚不能直接一键转为任务（`TodoItem`）或脱敏资产（`StoredArtifact`），资产缺少线程/任务关联筛选与标签编辑。

## 范围
- **Node & Hub 终端协议**：`terminal.resize`、`terminal.attach(history_lines)` 返回 `history`、WS `history`/`resize`/`state` 消息帧。
- **Thread 协同 API**：`POST /v1/fleet/threads/:ref/to-todo`、`POST /v1/fleet/threads/:ref/capture-artifact`、`POST /v1/todos/from-herdr`。
- **干净冷启动与预设体系**：`PA_SEED_PRESET=herdr|demo`、`GET /v1/presets`、`POST /v1/presets/apply`（幂等补齐不覆盖用户已有数据），扩展 Herdr 多终端协作预设项目与资产样本。
- **资产与推送深链**：`GET /v1/artifacts` 过滤参数与 `PATCH /v1/artifacts/:ref`（`If-Match` + 密钥脱敏 + 锁屏 `423`）；Push 通知补充安全 `route` 载荷。

## 非目标
- 不向手机端开放 Tier 3 高危动作直接审批或 `node update --force`。
- 不改变 `PGlite / PostgreSQL` 默认干净冷启动原则（未传 `PA_SEED_PRESET` 时不自动注入示例任务）。
