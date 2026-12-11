## ADDED Requirements

### Requirement: Routine SHALL 以触发器、策略与目标定义，并以 slot 保证幂等

Routine MUST 包含目标（bot 或 team）、`prompt`、一组触发器（`cron | once | webhook | event`）、`overlap`（`skip | queue`）、`missed`（`catch_up_once | skip`）与 `max_fires_per_hour`。每次触发 MUST 记录为 `RoutineFiring`，`(owner_ref, routine_ref, slot_key)` MUST 唯一。

#### Scenario: 同一 slot 重复触发

- **WHEN** 同一 `slot_key` 被触发两次（如 tick 重入或进程重启）
- **THEN** 第二次 SHALL 记为 `deduped`，SHALL NOT 启动第二个 Run

#### Scenario: 上一次仍在运行（skip）

- **WHEN** `overlap` 为 `skip` 且上一个 Run 未结束
- **THEN** 本次 SHALL 记为 `skipped_overlap` 且不启动 Run

#### Scenario: 上一次仍在运行（queue）

- **WHEN** `overlap` 为 `queue` 且上一个 Run 未结束
- **THEN** 本次 SHALL 记为 `pending`，待 tick 在空闲时启动

#### Scenario: 错过触发（机器休眠）

- **WHEN** 触发时间晚于计划超过 5 分钟且 `missed` 为 `catch_up_once`
- **THEN** SHALL 只补触发一次并记录；`missed` 为 `skip` 时记为 `missed_skipped`

#### Scenario: 每小时上限

- **WHEN** 一小时内触发数达到 `max_fires_per_hour`
- **THEN** 后续 SHALL 记为 `capped` 且不启动 Run

#### Scenario: 启动失败不重试

- **WHEN** `startRun` 抛错
- **THEN** SHALL 记为 `start_failed` 并已先推进 `next_fire_at`，SHALL NOT 在后续 tick 逐次重试

#### Scenario: unknown 只对账

- **WHEN** 已触发的 Run 状态变为 `unknown`
- **THEN** 结果 SHALL 为 `unknown`，只由对账循环处理，SHALL NOT 重发

#### Scenario: session_ended 不等于完成

- **WHEN** Run 会话结束
- **THEN** `outcome` SHALL 为 `session_ended`，SHALL NOT 写入 `CompletionEvidence` 或显示为「成功」

### Requirement: cron 求值 SHALL 按 IANA 时区计算且预览不触发

系统 SHALL 提供 5 字段 cron 求值（含时区、夏令时与月末），`POST /v1/routines/preview` SHALL 返回 `next_fires`，非法表达式 SHALL 返回 `error` 而非抛 500，且预览 SHALL NOT 产生 firing。

#### Scenario: 非法表达式

- **WHEN** 预览 `expr` 为 `61 * * * *`
- **THEN** 响应 SHALL 含 `error` 且 `next_fires` 为空

### Requirement: Webhook 触发 SHALL 使用哈希 token 且默认仅回环

`POST /v1/routines/:ref/fire` SHALL 要求 Bearer token；服务端 MUST 只存 sha256 并用 `timingSafeEqual` 比较；默认 SHALL 仅接受 loopback 来源，`LARES_ROUTINE_FIRE_REMOTE=true` 才放开。`rotate-token` 的 token SHALL 只在该响应中出现一次。

#### Scenario: 缺失或错误 token

- **WHEN** 请求无 token 或 token 错误
- **THEN** SHALL 返回 401 且不产生 firing

#### Scenario: 非回环来源

- **WHEN** 来源非 loopback 且未开启 `LARES_ROUTINE_FIRE_REMOTE`
- **THEN** SHALL 拒绝

#### Scenario: 走同一管线

- **WHEN** webhook 触发
- **THEN** SHALL 经过上限、预算、重叠管线，返回 `RoutineFireResponse`

#### Scenario: 请求级限流

- **WHEN** 同一来源地址每分钟请求超过 `LARES_ROUTINE_FIRE_RATE_PER_SOURCE`（默认 60，认证前计数），或认证失败超过 `LARES_ROUTINE_FIRE_AUTH_FAIL_PER_SOURCE`（默认 10），或同一 routine 的已认证请求超过 `LARES_ROUTINE_FIRE_RATE_PER_ROUTINE`（默认 30）
- **THEN** SHALL 返回 429 `rate_limited` 与 `Retry-After`，SHALL NOT 产生 firing；限流键空间 MUST 有上限；来源 MUST 取 socket 地址，SHALL NOT 信任 `X-Forwarded-For`。开启 `LARES_ROUTINE_FIRE_REMOTE` 时 SHALL NOT 只依赖每小时业务上限

### Requirement: 创建 Routine SHALL 按 Idempotency-Key 幂等

`POST /v1/routines` 携带 `Idempotency-Key` 时 SHALL 复用 owner 维度的幂等回执（scope `routines:create`，按请求体摘要比对）。

#### Scenario: 同键同体重放

- **WHEN** 同一 owner 以相同 key、相同请求体再次创建
- **THEN** SHALL 返回 200、`idempotent-replayed: true` 与原 routine（取其当前投影），SHALL NOT 新建

#### Scenario: 同键不同体

- **WHEN** 同一 owner 以相同 key、不同请求体创建
- **THEN** SHALL 返回 409 `idempotency_conflict`，SHALL NOT 新建

### Requirement: Web SHALL 提供 Webhook、事件触发与令牌轮换的配置入口

例行编辑器 SHALL 可开关「按时间」、开关 Webhook、增删事件触发（事件类型只能从白名单选择，至多 8 条字段匹配）；已保存且带 Webhook 的例行 SHALL 显示令牌尾号、生成 / 轮换（二次确认）入口、调用地址、curl 示例与「默认仅本机」说明。明文令牌 SHALL 只在轮换响应后显示于内存，SHALL NOT 写入存储。

#### Scenario: 轮换后继续编辑

- **WHEN** 用户轮换令牌后再保存编辑
- **THEN** 编辑器 SHALL 使用刷新后的 revision，保存 SHALL NOT 冲突，Webhook 令牌 SHALL 保持有效

### Requirement: 事件触发 SHALL 只入队并防自激

事件触发 SHALL 仅匹配白名单 `event_type` 与 `match` 字段，只入队由 tick 启动；带本 routine 标签的事件 SHALL 被忽略。

#### Scenario: 自激

- **WHEN** 某 routine 启动的 Run 产生的事件匹配该 routine 自己的触发器
- **THEN** SHALL 忽略，不产生 firing

### Requirement: Resident SHALL 投影为只读虚拟 Routine 且不双触发

列表 SHALL 把 `bot.resident` 投影为 `source: 'resident'` 的只读 Routine；保存 cron 日程时 SHALL 在同一调用内创建真实 routine 并关闭 `resident.enabled`。

#### Scenario: 转换

- **WHEN** 用户在 Bot 上保存 cron 日程
- **THEN** SHALL 创建真实 routine 且 `resident.enabled` 为 false

### Requirement: 能力位与总闸 SHALL fail-closed

`routines_v1` 缺省为 false；`LARES_ROUTINES_ENABLED=false` 时所有 `/v1/routines*` SHALL 不可用，Web SHALL 显示 `EmptyBlocker`，SHALL NOT 回退假数据。

#### Scenario: 能力位关闭

- **WHEN** `features.routines_v1` 不为 true
- **THEN** 例行页 SHALL 显示阻断说明，不渲染 mock 数据

### Requirement: 修改 SHALL 使用乐观并发

`PATCH /v1/routines/:ref` SHALL 要求 `If-Match` 为当前 `revision`。

#### Scenario: 版本过期

- **WHEN** `If-Match` 与当前 `revision` 不符
- **THEN** SHALL 返回 409 且不修改
