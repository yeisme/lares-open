# 类型化 DAG 委派、DelegationPacket、TriageIntake 与 5s/10s SLA 规格

## ADDED Requirements

### Requirement: 类型化 TeamRunGraph DAG SHALL 支持可配置深度、能力路由与环路守卫
控制面 MUST 升级 `server/src/teams/` 与待建 `server/src/subagents/` 以支持基于 `capability_tags` 的通用节点路由、按团队策略配置的深度与扇出上限（解除硬编码 2 层限制）、DAG 拓扑环路检测以及同图内 `bot_llm | byoa_acp | herdr_terminal` 跨运行时混编。存在环路或超出团队深度/扇出策略的图提交 MUST 在准入前被拒绝。

#### Scenario: 提交含环路或超限深度的 DAG
- **WHEN** 客户端提交包含循环依赖节点或超出团队策略 `max_depth` 的 `TeamRunGraph`
- **THEN** 控制面拒绝调度并返回 `400 invalid_argument`，不创建任何子 Run

### Requirement: `DelegationPacket` SHALL 强制执行最小上下文隔离与叶子禁派生
子代理任务派发 MUST 封装为结构化 `DelegationPacket`（仅包含 `goal`、`scoped_context_refs`、`expected_output_schema` 与 `budget_slice`），严禁将父会话完整历史记录或未在 `scoped_context_refs` 授权的记忆/连接器凭据透传给子任务；`can_delegate === false` 的叶子节点尝试再次调用 `spawnSubagent` 时 MUST 被拒绝。

#### Scenario: 叶子节点尝试越权派生子任务
- **WHEN** 持有 `can_delegate: false` 的子 Run 调用 `/v1/runs/:ref/subagents`
- **THEN** 控制面返回 `403 forbidden`（`leaf_delegation_forbidden`）并阻断执行

### Requirement: `TriageIntake` 准入闸门 SHALL 规范过滤外部触发事件
新建 `server/src/triage/` MUST 为外部 IM、Webhook 与非 `no_agent` 自动触发器维护持久化 `TriageIntake` 队列，状态机严格限定为 `pending_triage | accepted | snoozed | declined | duplicate`（并保留 `server/src/triage.ts` 兼容门面导出）。符合自动分诊规则的请求可晋升为 `accepted`，命中幂等指纹的请求归并至 `duplicate`，其余请求 MUST 停留于 `/inbox` 分诊队列，防止噪声直接污染活跃执行泳道。

#### Scenario: 外部噪声 Webhook 进入 TriageIntake 队列
- **WHEN** 未命中自动接单规则的外部 Webhook 事件到达控制面
- **THEN** 事件以 `pending_triage` 状态写入 `/inbox` Triage 队列而非直接派生执行 Run

### Requirement: 跨节点与子代理委派 SHALL 执行 5s ACK / 10s Heartbeat SLA 守护
`FleetHub` 与子代理运行时对每个已派发任务 MUST 启动 **5 秒 ACK** 与 **10 秒 Heartbeat** 监控；任一阶段超时未收到回执或心跳，任务状态 MUST 自动转为 `unknown` 并标记 `reconcile_required = true`，只能进入只读对账路径，严禁触发盲目自动重跑。

#### Scenario: 远端节点或子代理超过 10 秒未上报心跳
- **WHEN** 已收到 ACK 的外部任务在连续 10 秒内未发送心跳或进度事件
- **THEN** 看门狗将该 Run 标记为 `unknown` 与 `reconcile_required = true`，阻塞自动重试并向 `/inbox` 投递对账提示
