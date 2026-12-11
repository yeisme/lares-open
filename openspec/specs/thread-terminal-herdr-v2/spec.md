# thread-terminal-herdr-v2 Specification

## Purpose
Define the behavioral contract and invariants for thread terminal herdr v2 in Lares, covering 终端自适应尺寸与历史回放; 线程转任务与捕获私密资产; 干净冷启动下的幂等预设与 Herdr 项目映射.
## Requirements
### Requirement: 终端自适应尺寸与历史回放
Hub 与 `lares-node` MUST 支持在 `terminal.attach` 时返回最近 `history_lines` 行历史缓冲，并在 WebSocket 会话中接收 `{ type: "resize", cols, rows }` 调整终端尺寸。

#### Scenario: 建连回放与尺寸同步
- **WHEN** 客户端通过有效短期票据连接 `/v1/fleet/terminals/:ref/stream` 并发送 `resize`
- **THEN** 服务端推送 `history` 首包并把 `cols × rows` 转发到 `lares-node`，`terminal.frame` 序号保持单调递增。

### Requirement: 线程转任务与捕获私密资产
系统 MUST 支持将活跃或历史线程一键转为任务（`POST /v1/fleet/threads/:ref/to-todo`）或将最近终端输出脱敏存为私密资产（`POST /v1/fleet/threads/:ref/capture-artifact`）。

#### Scenario: 线程输出捕获并脱敏
- **WHEN** 终端最近输出包含密钥样式字符串并调用 `capture-artifact`
- **THEN** 产物正文以 `[REDACTED]` 脱敏保存，标记 `sensitivity: "private"` 与 `thread_ref`，并要求 `Idempotency-Key`。

### Requirement: 干净冷启动下的幂等预设与 Herdr 项目映射
`PGlite / PostgreSQL` 默认 MUST 保持干净冷启动；`POST /v1/presets/apply` 与 `POST /v1/todos/from-herdr` MUST 按稳定 ref 幂等写入，不覆盖已有数据。

#### Scenario: 重复应用预设不覆盖用户修改
- **WHEN** 用户修改已导入预设任务标题后再次调用 `POST /v1/presets/apply`
- **THEN** 用户修改的任务保持不变，仅缺失的预设项被补齐。

