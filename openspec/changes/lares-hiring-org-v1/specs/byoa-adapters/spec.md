## ADDED Requirements

### Requirement: BYOA 外部员工适配器 SHALL 通过统一契约声明能力并经探测可用

系统 MUST 在 `server/src/runtime/` 暴露标准化 BYOA 适配器注册表（`GET /v1/byoa/adapters`）与连通性探测（`POST /v1/byoa/adapters/:ref/probe`），支持将 Claude Code、Codex、OpenClaw、Hermes、Ollama 及自定义 stdio 运行时映射为受管员工执行后端。探测结果 MUST 返回明确状态（`ready | unreachable | misconfigured`），SHALL NOT 静默回退到假执行器。

#### Scenario: 未安装或不可达的外部运行时 fail-closed
- **WHEN** owner 探测未安装或离线状态的外部适配器
- **THEN** 探测接口 SHALL 返回 `unreachable` 与可读原因，且将该适配器用于正式派单时 SHALL 明确拒绝而非静默降级为 mock

### Requirement: BYOA 外部员工 SHALL 受控制面预算、环境清洗与取消升级约束

所有经 BYOA 适配器启动的 Run MUST 经过与内置运行时相同的环境变量清洗（`env scrub`）、预算熔断检查与取消升级链路（SIGINT/SIGTERM 升级与超时兜底）。外部运行时进程异常退出或心跳超时时，Run MUST 进入 `unknown` 并交由 `ReconcilePort` 对账。

#### Scenario: 预算达 100% 阻断外部员工开工
- **WHEN** 绑定了 Claude Code 或 OpenClaw 适配器的员工当期预算达到 100%
- **THEN** 控制面 SHALL 在派单前拒绝启动外部进程，并向收件箱发出 `budget` 提醒

#### Scenario: 外部进程失联进入 unknown 对账
- **WHEN** 外部运行时在任务执行中途失去心跳或连接中断
- **THEN** 控制面 SHALL 将 Run 状态置为 `unknown` 且保留原 reservation，SHALL NOT 自动重新拉起第二次外部进程
