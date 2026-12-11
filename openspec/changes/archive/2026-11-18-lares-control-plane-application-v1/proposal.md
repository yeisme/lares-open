# Lares 控制面 Application v1

## Why

当前控制面已经有 Goal、Observation、ProductRun、Approval、ExecutionReceipt、事件投影和异步运行时基础，但入口合同仍按 HTTP、CLI、MCP 分别描述。相同业务动作因此可能出现不同参数校验、错误形状、幂等语义和恢复提示；客户端也无法仅凭一次响应判断“已接收”“正在执行”“结果未知”与“已完成”的差别。

本 change 冻结一个跨入口的 **Application Command** 边界，并以 **Canonical Result** 作为唯一业务结果形状。HTTP、`pa` CLI、stdio/HTTP MCP 都只负责协议适配、身份解析、参数解码和输出渲染；业务授权、状态转换、幂等、事件、恢复和兼容迁移均由同一 Application 层完成。

## What Changes

1. 定义 `ApplicationCommand`：包含 `action`、版本、owner/actor、规范化参数、幂等上下文、确认摘要和来源元数据；写入和只读动作共用 action catalog。
2. 定义 `CanonicalResult`：统一表达 `accepted`、`queued`、`running`、`succeeded`、`failed`、`unknown`、`replayed`、`reconcile_required` 等状态，携带资源引用、事件游标、恢复合同和安全错误。
3. 规定 HTTP、CLI、MCP 的适配矩阵：三种入口不得自行实现领域分支；同一命令在三种入口必须得到等价的 canonical payload 和错误 code。
4. 冻结错误恢复合同：`unknown` 不等于 `failed`，不自动重放不确定的外部副作用；只能通过 `reconcile` 或明确的人工恢复合同继续。
5. 冻结幂等合同：写命令必须使用稳定 `Idempotency-Key`/`idempotency_key`，按 owner + action + key + payload digest 判定 replay 或冲突；同 key 不得改变原始副作用。
6. 规定从现有 HTTP handlers、CLI actions、MCP router 到 Application 层的兼容迁移、双读/影子验证、回滚和数据 backfill 顺序。
7. 规定单元、契约、适配器、故障注入、迁移和端到端验收；本阶段只产出规格，不改实现代码、不安装依赖、不调用真实付费服务。

## Non-goals

- 本 change 不实现业务 handler、数据库迁移、CLI parser、MCP server 或 Web UI。
- 不改变 Goal 完成门禁、最大委托深度、owner 隔离、Herdr 故障隔离和 Worktree 单写入者等既有不变量。
- 不把 HTTP 状态码、CLI exit code 或 MCP JSON-RPC 错误码当作 canonical 业务状态；它们只是映射层表现。
- 不引入新的 provider、凭据存储、远端遥测或 `@oomol-lab/open-connector`。
- 不把旧 snapshot 或外部运行时的最终文本直接当作控制面事实；未知外部效果必须保留为 `unknown`。

## Owners and boundaries

| 范围 | owner | 合同边界 |
| --- | --- | --- |
| Application Command、Canonical Result、action catalog、错误/恢复/幂等 | `agent/personal-assistant` | 唯一 canonical application owner |
| HTTP、CLI、MCP adapter | `agent/personal-assistant` | 只做协议转换与输出渲染 |
| Goal、Run、Approval、Receipt、Event canonical state | `agent/personal-assistant` | 复用既有 aggregate 和 repository contract |
| 客户端投影 | `client/personal-assistant` | 只消费 canonical result / event，不持有领域写入逻辑 |
| 外部 runtime 事实 | Herdr/Hermes/执行器 | 作为受控输入，不能取代控制面状态 |

## Compatibility and rollback

- 现有 HTTP 路径、CLI 命令和 MCP action 名称先保留，内部转发到同一个 Application Command；旧响应字段在兼容窗口内保留，不承诺旧字段拥有新的语义。
- 迁移采用 additive schema、canonical shadow-read、等价性比较、按 action 切换和可观测回滚；旧路径不得与新路径双重执行外部副作用。
- 如果 canonical handler 或持久化写入出现问题，关闭新 dispatch flag，回到现有入口的兼容 adapter；已经提交的 `unknown` 不得被回滚伪装为 `failed`，继续按 reconcile 处理。
- 旧 idempotency 记录只在 owner、action、payload digest 可确定对应时 backfill；冲突或缺失证据时停在 `reconcile_required`，不覆盖记录。

## Acceptance summary

验收必须证明：

1. 相同规范化命令从 HTTP、CLI、MCP 进入同一 application action，并产生等价 canonical result。
2. 成功、拒绝、校验错误、重复请求、payload 冲突、超时、连接中断、进程重启和恢复均有稳定 code、状态和 recovery hint。
3. 未知外部副作用不自动重放；reconcile 使用原始 command/ref/digest 并可安全审计。
4. 迁移期间旧入口兼容、无双写副作用，回滚不丢 canonical state。
5. 所有验收可使用项目已有测试/验证命令；本阶段只运行 OpenSpec validate。
