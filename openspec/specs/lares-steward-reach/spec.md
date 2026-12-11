# lares-steward-reach Specification

## Purpose
Define the behavioral contract and invariants for lares steward reach in Lares, covering 通道设置 SHALL 强制执行 revision 乐观锁并发控制并保护密钥只进不出; 外部通知通道 SHALL 严格遵守隐私计数摘要铁律; 锁屏状态 SHALL 阻断外部敏感通道并记录审计，同时保持 Web Push 与前端锁屏投影一致; 多通道与 Web Push SHALL 具备去重保护、递增幂等与按实例隔离策略.
## Requirements
### Requirement: 通道设置 SHALL 强制执行 revision 乐观锁并发控制并保护密钥只进不出
系统在 `PUT /v1/channels/settings` 时 SHALL 通过请求体 `expected_revision` 或 HTTP `If-Match` 请求头校验并发版本，缺失版本时返回 `428 precondition_required`，非整数格式返回 `400 invalid_argument`，版本不匹配返回 `409 revision_conflict`；所有读取与更新响应 SHALL 绝不回传明文 `app_secret`、`user_access_token` 或 Webhook `secret`，仅返回 `*_set` 布尔位、`*_source` 来源与 `secretHint` 脱敏提示（长度 `<= 8` 显示 `••••`，长度 `> 8` 显示 `…` 加末 4 位），且不同 `owner_ref` 之间保存的通道设置与密钥 SHALL 严格隔离。

#### Scenario: 缺失、非法与冲突的 revision 分别返回 428、400 与 409
- **WHEN** 客户端调用 `PUT /v1/channels/settings` 且未提供 `expected_revision` 与 `If-Match`
- **THEN** 控制面 SHALL 返回 HTTP `428` 与错误码 `precondition_required`
- **WHEN** 客户端提供的 `If-Match` 为非整数字符串（如 `"not-a-number"`）
- **THEN** 控制面 SHALL 返回 HTTP `400` 与错误码 `invalid_argument`
- **WHEN** 客户端提供的 `expected_revision` 与服务端当前 `revision` 不一致
- **THEN** 控制面 SHALL 返回 HTTP `409` 与错误码 `revision_conflict`

#### Scenario: 密钥脱敏、留空保留与跨 owner 隔离
- **WHEN** owner A 保存长度为 4 的飞书 `app_secret` 与长度为 18 的 Webhook `secret`，随后仅修改 `default_chat_id` 且省略密钥字段再次保存
- **THEN** 返回的 `ChannelSettingsView` SHALL 仅包含 `app_secret_hint: "••••"` 与 `secret_hint` 末四位，绝不包含任何明文密钥；第二次保存后已存密钥 SHALL 保持有效；且 owner B 查询 `GET /v1/channels/settings` 时 `app_secret_set` 与 `ready` SHALL 为 `false`（在未配置进程级环境变量兜底时）

### Requirement: 外部通知通道 SHALL 严格遵守隐私计数摘要铁律
向飞书、Webhook 与 Web Push 等外部通道派发业务事件或管家晨报/提醒时，系统 SHALL 仅构造固定话术与纯数字计数摘要（如 `open_todos`、`approvals_pending`、`overdue`、`needs_you`），SHALL 绝不外发待办 `title`、晨报 `text`、聊天 `preview` 或运行 `summary`；完整正文仅允许写入应用内 `chat` 通道；且来源于连接器线程（`thread_kind === 'connector'`）或带 `via_connector === 'cn_feishu_native'` 标记的事件 SHALL 不再向外部通道回流扇出。

#### Scenario: 晨报与业务事件外发不含任何敏感正文
- **WHEN** 用户存在包含敏感标题的逾期待办，且系统产生带 `preview` 的 `chat.message_posted`、带 `summary` 的 `run.status_changed` 及管家晨报
- **THEN** 发送到飞书与 Webhook 的载荷 SHALL 仅包含计数级摘要与固定话术（如「管家晨报：1 项已逾期。」），绝不包含待办标题、晨报正文、`preview` 或 `summary`，而应用内 `chat` 线程 SHALL 完整保留晨报正文

### Requirement: 锁屏状态 SHALL 阻断外部敏感通道并记录审计，同时保持 Web Push 与前端锁屏投影一致
当设备处于锁屏状态（`control.store.deviceLocked` 为 `true`）时，`gateExternal` SHALL 跳过向 `feishu` 与 `webhook` 的外发投递，并在 `channel_deliveries` 中写入 `status: "skipped"`、`reason: "device_locked"` 的审计记录，且绝不抛出异常阻断主流程；`web_push` 因其载荷仅含通用话术，在业务事件触发及 `deliverBrief` 时 SHALL 不受锁屏阻断；前端 `StewardBriefCard` 在锁屏态下 SHALL 将晨报正文与事项标题遮蔽为 `已保护（锁屏）`，同时清晰渲染各通道送达状态角标（含可访问 `aria-label`）。

#### Scenario: 锁屏时跳过飞书/Webhook 并留痕，Web Push 通用提示仍可发送
- **WHEN** `deviceLocked` 为 `true` 时触发 `approval.created` 或管家 `deliverBrief`
- **THEN** 系统 SHALL 不向飞书与 Webhook 发起任何出网请求，并为两个通道写入 `status: "skipped"`、`reason: "device_locked"` 的投递回执；同时 `deliverBrief` 下的 `web_push` 通用提示（「今日晨报已送达」）仍可正常推送

### Requirement: 多通道与 Web Push SHALL 具备去重保护、递增幂等与按实例隔离策略
`ChannelDeliveryService` SHALL 使用 5 分钟 TTL + LRU 去重槽对 `web_push`、`feishu`、`webhook` 三类通道执行 `(owner, channel, dedupeKey)` 去重；向飞书出站时 SHALL 使用带投递序号的幂等键 `chfs:<owner>:<dedupeKey>:<seq>` 以避免跨越 5 分钟去重窗口后与适配器持久 `receipts` 缓存冲突；`PushSender` SHALL 先执行只读去重/限流检查，再执行按 `store` 实例隔离注册的 `PushPolicy.shouldSend`（`WeakMap`），被静默时段或熔断拦截的事件 SHALL 仅写入 `skipped` 审计而不写入去重/限流表；`approval.created` 的推送 `tag` SHALL 为 `approval:<aggregate_ref>`；带 `silent_push: true` 的 `chat.message_posted` SHALL 不再重复推送。

#### Scenario: 被免打扰或熔断拦截的推送在窗口内解除后仍可重放，且多实例策略互不覆盖
- **WHEN** 某 `event_id` 的推送在 `quiet_hours` 或 `notification_kill_switch` 开启期间被拦截，随后在同一 5 分钟窗口内结束免打扰或关闭熔断并重放该事件；且同时存在第二个独立的 `ControlPlane` 实例开启了熔断
- **THEN** 第一个实例的 `web_push` 在条件恢复后 SHALL 成功送达而不被去重表吞掉，且两个 `ControlPlane` 实例的推送熔断与通道策略 SHALL 完全隔离互不影响

#### Scenario: 飞书跨去重窗口投递不发生 409 冲突或漏发
- **WHEN** 同一 `brief_ref` 在 5 分钟内连续调用两次 `deliverBrief`，并在超过 5 分钟窗口后再次投递
- **THEN** 前两次调用 SHALL 去重为仅实际投递 1 次；超过 5 分钟窗口后的第三次投递 SHALL 使用递增序号后的新 `idempotency_key` 成功发送到飞书端点

### Requirement: 飞书出站与 Webhook 在超时或 5xx 时 SHALL 映射为 unknown 仅对账不自动重试
当飞书 OpenAPI 传输层或 Webhook 投递遇到网络异常、请求超时或 HTTP `5xx` 响应时，系统 SHALL 将结果映射为 `status: "unknown"` 且 `reconcile_required: true`（`POST /v1/connectors/feishu/outbound` 返回 HTTP `202`），SHALL 绝不自动重试；前端 `ChannelsPanel` 与 `StewardPanel` 对 `degraded` / `unknown` 状态 SHALL 仅提供刷新对账操作，绝不提供自动或盲目重试按钮。

#### Scenario: 飞书 502/超时 返回 unknown 且前端无重试按钮
- **WHEN** 飞书消息接口返回 HTTP `502` 或发生网络超时
- **THEN** `POST /v1/connectors/feishu/outbound` SHALL 返回 HTTP `202` 与 `{ status: "unknown", reconcile_required: true }`，且 `ChannelDeliveryService` 投递回执记为 `status: "unknown"`；前端 `StewardPanel` 对该通道仅展示「对账核实（不重发）」入口且不存在「重试」按钮

### Requirement: 出网目标配置与调用 SHALL 执行严格 SSRF 校验与禁用重定向
在设置 Webhook URL 或飞书 `base_url` 以及实际执行出网请求前，系统 SHALL 校验协议仅限 `http:` / `https:`、禁止 URL 内嵌凭据，并拒绝回环地址（`127.0.0.0/8`、`localhost`、`[::1]`、`[::ffff:127.0.0.1]`）、未指定地址（`0.0.0.0`、`::`）、私网与 CGNAT 网段（`10/8`、`172.16/12`、`192.168/16`、`100.64/10`、`fc00::/7`）、链路本地与云元数据地址（`169.254/16`、`fe80::/10`、`metadata.google.internal`、`metadata.goog`）以及 `2002::/16` 6to4 地址；所有出网 `fetch` 请求 SHALL 强制设置 `redirect: 'error'`；在生产环境（`NODE_ENV=production`）中，`assertFeishuBaseUrl` SHALL 强制拒绝 loopback 地址。

#### Scenario: 拒绝 IPv6 回环、IPv4-mapped 与内网元数据 URL 并禁止重定向
- **WHEN** 客户端尝试将 Webhook URL 或飞书 `base_url` 更新为 `http://[::1]:8080/hook`、`http://[::ffff:127.0.0.1]:9000/hook`、`http://169.254.169.254/latest/meta-data` 或 `https://user:pw@hooks.example.com/hook`
- **THEN** 控制面 SHALL 拒绝保存并返回 HTTP `400 invalid_argument`；实际 Webhook 与飞书请求在调用 `fetch` 时 SHALL 携带 `redirect: 'error'`

### Requirement: 通知通道与飞书出站能力位 SHALL 遵循 fail-closed 契约解析
控制面 `GET /v1/capabilities` SHALL 显式声明 `features.notification_channels: true` 与 `features.feishu_outbound: true`；共享契约 `parseCapabilities` / `normalizeCapabilities` SHALL 仅在字段严格等于布尔值 `true` 时解析为 `true`，字段缺失或为字符串/数字等其他类型时一律 fail-closed 解析为 `false`；未知通道健康状态 SHALL 归一化为 `degraded`，未知投递状态 SHALL 归一化为 `unknown` 且 `reconcile_required: true`。

#### Scenario: 非严格布尔能力位与未知状态按 fail-closed 处理
- **WHEN** `parseCapabilities` 收到 `{ features: { notification_channels: "true", feishu_outbound: 1 } }` 或空对象，或 `normalizeChannelStatusItem` / `normalizeChannelDeliveryRecord` 收到未知状态枚举
- **THEN** `notification_channels` 与 `feishu_outbound` SHALL 均解析为 `false`，未知通道状态 SHALL 归一化为 `degraded`，未知投递状态 SHALL 归一化为 `unknown` 与 `reconcile_required: true`

### Requirement: 管家晨报 SHALL 非阻塞扇出并保持 Brief.channels 诚实语义，且统一免打扰时段
`StewardService.generateBrief` SHALL 在写入应用内 `chat` 后立即返回而不阻塞于外部通道网络请求；外部通道异步投递完成后，`applyBriefDelivery` SHALL 仅将确认 `status === "sent"` 的通道写入 `Brief.channels`，而将全量通道投递状态与原因记录在 `Brief.delivery`；同时 `StewardService` 提醒静默判断 SHALL 优先采用 `channel_settings.quiet_hours`（未启用时回退 22:00-07:00）。

#### Scenario: 外部通道部分送达、部分 unknown 时 Brief.channels 仅收录已送达通道
- **WHEN** 飞书通道挂起后最终返回 HTTP `502`（映射为 `unknown`），而 Webhook 返回 `200 OK`（映射为 `sent`）
- **THEN** `generateBrief` SHALL 立即非阻塞返回初始 `channels: ["chat"]`；异步扇出结束后，持久化 `Brief.channels` SHALL 更新为 `["chat", "webhook"]`（不包含 `feishu`），且 `Brief.delivery` SHALL 同时包含 `webhook: sent` 与 `feishu: unknown`

