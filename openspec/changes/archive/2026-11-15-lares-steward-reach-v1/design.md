# 技术与架构设计：lares-steward-reach-v1

## 一、投递链路与门禁总览

```mermaid
flowchart TD
    E["事件源<br/>ControlPlane 事件 / Steward 晨报与提醒"] --> Route{"事件路由"}

    Route -->|"control.store.emit"| PushMap["PushSender.payloadForEvent<br/>过滤 silent_push / 非终态 / resident 重复"]
    Route -->|"control.store.emit"| ExtMap["ChannelDeliveryService.onEvent<br/>过滤 steward_* 与 cn_feishu_native 回流<br/>生成纯数字计数摘要 externalNoticeFor"]
    Route -->|"Steward generateBrief / nudge"| ChatOut["应用内 chat 通道<br/>postBotMessageAs silent_push=true<br/>写入完整正文"]
    ChatOut -->|"异步非阻塞扇出"| BriefFan["deliverBrief / deliverNudge<br/>生成计数级摘要 briefNoticeLine"]

    PushMap --> PushDedupRead["只读去重检查<br/>event_id 5m / dedupe_key 5m / owner+tag 30s"]
    PushDedupRead -->|"命中重复"| DropPush["丢弃 不发送"]
    PushDedupRead -->|"未命中"| PushGate{"PushPolicy.shouldSend<br/>killSwitch / web_push.enabled<br/>events 开关 / quiet_hours"}
    PushGate -->|"拒绝 不写去重表"| PushAudit["recordPushDelivery<br/>记 skipped + reason"]
    PushGate -->|"放行"| PushWrite["写入去重/限流表<br/>AES-128-GCM + VAPID 发送"]
    PushWrite --> PushReceipt["recordPushDelivery<br/>记 sent/failed/skipped 404/410删订阅"]

    ExtMap --> ExtActive{"飞书 / Webhook<br/>已启用且凭据/URL就绪?"}
    ExtActive -->|"否"| StopExt["不投递"]
    ExtActive -->|"是"| ExtGate{"gateExternal 门禁<br/>killSwitch / events 开关<br/>quiet_hours / deviceLocked"}
    ExtGate -->|"device_locked"| SkipLocked["appendDelivery<br/>status=skipped reason=device_locked"]
    ExtGate -->|"其他拦截"| SuppressExt["appendDelivery<br/>status=suppressed + reason"]
    ExtGate -->|"放行"| SlotClaim["deliverySlots.claim<br/>5m TTL+LRU 去重槽 per owner+channel+key"]

    BriefFan --> BriefGate{"gateExternal 门禁<br/>含 device_locked 判断"}
    BriefGate -->|"device_locked"| BriefLockedSplit["feishu/webhook 记 skipped/device_locked<br/>deliverBrief 下 web_push 仍经去重槽发通用话术"]
    BriefGate -->|"其他拦截"| BriefSupp["appendDelivery status=suppressed"]
    BriefGate -->|"放行"| SlotClaim

    SlotClaim -->|"web_push"| PushSend["pushSender.sendToOwner<br/>写入 web_push 回执"]
    SlotClaim -->|"feishu"| FsOut["FeishuOfficeAdapter.sendOutbound<br/>递增幂等键 chfs:owner:key:seq<br/>tenant_access_token + redirect:error"]
    SlotClaim -->|"webhook"| WhOut["POST webhook.url<br/>HMAC-SHA256 X-PA-Signature<br/>8s 超时 + redirect:error"]

    FsOut -->|"2xx code=0"| FsSent["回执 sent + receipt_ref"]
    FsOut -->|"网络异常 / 超时 / 5xx"| FsUnk["回执 unknown<br/>reconcile_required=true"]
    FsOut -->|"4xx / 业务拒绝"| FsDen["回执 denied / failed"]

    WhOut -->|"2xx"| WhSent["回执 sent"]
    WhOut -->|"网络异常 / 超时 / 5xx"| WhUnk["回执 unknown<br/>reconcile_required=true"]
    WhOut -->|"4xx"| WhDen["回执 denied"]

    PushReceipt & PushSend & FsSent & FsUnk & FsDen & WhSent & WhUnk & WhDen --> Store["ChannelStore.appendDelivery<br/>memory-first + per-owner 串行写穿 Drizzle"]
    Store -->|"晨报回写 applyBriefDelivery"| BriefMerge["Brief.channels 仅收 sent<br/>Brief.delivery 记录全量状态与 reason"]
```

## 二、异步晨报与状态对账时序

```mermaid
sequenceDiagram
    participant U as 用户 / 定时器
    participant S as StewardService
    participant C as ControlPlane (chat)
    participant D as ChannelDeliveryService
    participant F as 飞书 / Webhook / Push

    U->>S: generateBrief(owner, trigger)
    S->>C: postBotMessageAs(..., { silent_push: true })
    C-->>S: message_ref（仅应用内可见完整正文）
    S->>S: 持久化 Brief (channels=['chat'])
    S--)D: void deliverBrief(owner, { brief_ref, day, counts })
    S-->>U: 立即返回 Brief（不阻塞于外部网络）

    D->>D: gateExternal + deliverySlots.claim
    par 并发 fan-out（仅纯数字计数摘要）
        D->>F: Web Push / Feishu / Webhook
    end
    F-->>D: 200 OK 或 超时/5xx
    D->>D: ChannelStore.appendDelivery(sent / unknown)
    D-->>S: records
    S->>S: applyBriefDelivery<br/>sent -> 追加进 Brief.channels<br/>全量 -> 写入 Brief.delivery
```

## 三、关键设计决策与理由

### 1. 外部通道只发计数级摘要（隐私铁律）
- **决策**：`externalNoticeFor` 与 `briefNoticeLine` 仅依据 `event_type` 与数值计数（如 `open_todos`、`approvals_pending`、`overdue`、`needs_you`）构造固定话术与纯数字摘要，**严禁**读取或拼接 `preview`、`summary`、`text` 或待办 `title`；完整文本仅由 `chat` 通道承载。`ChannelTest` 仅在用户显式触发测试时允许传入自定义测试文本。
- **理由**：飞书群聊/消息中转服务器、Webhook 下游及浏览器推送服务均属于控制面边界之外的传输链路，只发送计数级摘要可确保即便在锁屏通知预览或第三方转发场景下也不会泄露私人业务正文。

### 2. `unknown` 只对账不自动重试
- **决策**：在 `createFeishuOpenApiTransport` 与 `ChannelDeliveryService.deliverToWebhook` 中，所有网络错误、超时（`AbortSignal.timeout(8_000)`）及 HTTP `5xx` 响应一律映射为 `unknown` 并标记 `reconcile_required: true`（`/v1/connectors/feishu/outbound` 返回 HTTP `202`）。前端 `ChannelsPanel`、`StewardPanel` 对 `degraded` / `unknown` 仅渲染「刷新对账 / 对账核实（不重发）」按钮，不提供自动重试或一键重发按钮。
- **理由**：`5xx` 与超时意味着请求可能已被上游受理但回执丢失，自动重试会导致重复消息或重复写入；只能通过人工或状态查询进行对账。

### 3. 飞书幂等键带投递序号
- **决策**：`ChannelDeliveryService.nextFeishuIdemKey` 为同一 `(owner, dedupeKey)` 维护递增序号 `feishuIdemSeq`（上限 `2048`），生成形如 `chfs:${owner}:${dedupeKey}:${seq}` 的幂等键传给 `FeishuOfficeAdapter.sendOutbound`。
- **理由**：`ChannelDeliveryService` 的去重窗口为 5 分钟（`DELIVERY_DEDUPE_MS`），而 `FeishuOfficeAdapter.receipts` 是跨窗口持久缓存（LRU 上限 4096）。若直接拿 `dedupeKey` 作为 `idempotency_key`，超过 5 分钟再次合法投递时，如果文案计数变化会触发 `409 idempotency_conflict`，如果文案未变则会命中旧 `replayed` 回执而漏发真实飞书消息。加入投递序号既保留同一去重窗口内的去重能力，又避免跨窗口冲突。

### 4. 出网 SSRF 防护与 `redirect: 'error'`
- **决策**：`server/src/channels/egress.ts` 的 `assertSafeOutboundUrl` 与 `feishu-transport.ts` 的 `assertFeishuBaseUrl` 先通过 `normalizeHost` 去除 IPv6 方括号，再校验：
  - 协议仅限 `http:` / `https:`，拒绝内嵌 `username`/`password`；
  - IPv4 拦截 `127.0.0.0/8`、`0.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`（含云元数据 `169.254.169.254`）、`100.64.0.0/10`（CGNAT）；
  - IPv6 拦截 `::`、`::1`（`[::1]`）、IPv4-mapped `::ffff:0:0/96`（如 `[::ffff:127.0.0.1]`）、链路本地 `fe80::/10`、唯一本地 `fc00::/7`、6to4 `2002::/16` 及解析失败的 IPv6 字面量；
  - 拦截 `localhost`、`metadata.google.internal`、`metadata.goog`；
  - 所有出网 `fetch` 强制 `redirect: 'error'`，防止通过 HTTP 3xx 跳转到内网；
  - 生产环境（`NODE_ENV=production`）在 `assertFeishuBaseUrl` 中强制拒绝 loopback 地址，仅非生产且显式设置 `LARES_FEISHU_ALLOW_LOOPBACK=1` 时放行本地联调端点（通道设置侧由 `LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1` 控制）。
- **理由**：用户可自行配置 Webhook URL 与飞书私有化/Mock `base_url`，必须系统性封堵 SSRF 与重定向绕过。

### 5. per-owner 写穿串行化与有界背压
- **决策**：`ChannelStore` 采用 memory-first + Drizzle（`PGlite` / `PostgreSQL`）写穿，内部维护 `queues: Map<string, { chain, pending }>`：
  - 同一 `owner` 的写入全部串行挂接到该 owner 的 `chain` 上按提交顺序执行；
  - 待写穿队列设置上限 `MAX_PENDING_PER_OWNER = 256`，超限时优先丢弃最旧的审计性 `delivery` 插入，**永不丢弃** `settings` 写穿；
  - 写穿异常在队列内捕获，避免 `UnhandledRejection`；
  - 启动 `attach(db)` 时 `channel_deliveries` 仅倒序加载最近 `ATTACH_LOAD_LIMIT = 500` 条（内存每 owner 上限 `MAX_DELIVERIES_PER_OWNER = 200`），不做全表扫描。
- **理由**：防止用户快速连续保存设置时，后发先落库或先发后落库造成旧 `revision` 覆盖新 `revision`，同时防止高频投递在慢数据库下导致内存无限增长。

### 6. 按实例隔离的策略回调（禁止全局单例覆盖）
- **决策**：
  - `channelsFor(control)` 使用 `WeakMap<ControlPlane, ChannelDeliveryService>` 按控制面实例缓存，`attachChannels(control)` 使用 `WeakSet` 幂等订阅；
  - `PushSender` 使用模块级 `storePolicies = new WeakMap<object, PushPolicy>()` 与 `hooked = new WeakSet<object>()`，每个 `store` 注册独立策略并通过闭包读取 `storePolicies.get(store)`；
  - `ChannelDeliveryService.feishuAdapterFor(owner)` 按 `owner` 隔离适配器，凭据闭包仅读取对应 `owner` 的 `channel_settings`（辅以进程级环境变量兜底）。
- **理由**：测试与多实例场景会并行创建多个 `ControlPlane`，全局单例回调会导致后创建的实例覆盖先创建的实例策略（如熔断开关失效）或跨 owner 串用凭据。

### 7. `Brief.channels` 只记确认 `sent` & 非阻塞扇出
- **决策**：`StewardService.generateBrief` 将完整晨报写入 `chat` 后立即持久化 `Brief`（初始 `channels: ['chat']`）并异步触发 `deliverBrief`，不等待外部网络即返回 HTTP 响应；待外部通道全部结算后，`applyBriefDelivery` 仅把 `status === 'sent'` 的通道名写入 `Brief.channels`，其余状态（`unknown`、`denied`、`skipped`、`suppressed`、`failed`）连同原因完整记录在 `Brief.delivery` 中。
- **理由**：既保证生成晨报接口不受外部飞书/Webhook 超时拖慢，又避免把 `unknown` / `skipped` / `failed` 通道误标为「已送达」。

### 8. 锁屏门禁与静默时段统一
- **决策**：
  - 锁屏态（`control.store.deviceLocked.get(owner)`）下，`gateExternal` 拦截 `feishu` 与 `webhook` 并记 `status: 'skipped', reason: 'device_locked'`；`PushSender.evaluatePush` 与 `deliverBrief` 中的 `web_push` 不受锁屏阻断，因为其载荷仅含不含敏感信息的通用话术（如「今日晨报已送达」「打开查看」）。
  - `StewardService.nudgeQuiet` 委托给 `ChannelDeliveryService.nudgeQuiet`：当 `channel_settings.quiet_hours.enabled` 开启时统一使用其时段、时区与免打扰规则，未启用时才回退管家默认 `22:00-07:00`。
- **理由**：避免用户在一处开启免打扰而另一处仍发提醒；并在锁屏期间保底通用唤醒提示的同时严防敏感上下文外泄。
