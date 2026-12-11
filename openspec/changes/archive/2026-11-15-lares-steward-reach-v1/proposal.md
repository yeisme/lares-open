# lares-steward-reach-v1：多通道通知触达与飞书出站闭环

- **Owner**: `agent/lares`
- **Status**: Implemented (Retroactive OpenSpec Alignment)

## Why

1. **L2 验收核心诉求（「通过飞书和 Push 找我」）**：管家（Steward）每日晨报、到期/逾期提醒、审批请求、Bot 回复、常驻运行终态与多机线程待确认事件，此前仅停留在应用内会话（`chat`）或基础浏览器推送（`web_push`）。用户离开工作台后，缺少通过飞书消息与签名 Webhook 及时触达的通道，也缺少统一的通道开关、免打扰时段、事件分类订阅与投递健康度可观测面板。
2. **隐私与安全边界需由控制面强制兜底**：外部通道（飞书、Webhook）及推送中继服务会经过第三方或设备锁屏界面，控制面必须强制执行「外部通道只发计数级摘要、锁屏跳过外部敏感投递、出网防 SSRF、凭据只进不出与按 owner 隔离」等不变量，避免业务文本泄露或内网探测风险。
3. **历史归档说明（唯一有效替代）**：旧仓 `agent/personal-assistant` 中的 `personal-assistant-notification-channels-v1` 变更集已 revert 作废（旧仓已冻结）。本变更集 `lares-steward-reach-v1` 在统一单仓 `agent/lares` 中落地并补齐审校加固，是其**唯一有效替代**。

## What Changes

- **多通道通知服务与持久化（`server/src/channels/`、`server/src/db/`）**：
  - 支持 `in_app`、`web_push`、`feishu`、`webhook` 四类通知通道及 `bot_reply`、`approval`、`run_terminal`、`resident_result`、`fleet_needs_you`、`todo_review`、`steward_brief`、`steward_nudge` 八类事件开关与 `quiet_hours` 免打扰配置。
  - 提供 `GET /v1/channels`、`GET /v1/channels/settings`、`PUT /v1/channels/settings`（强制 `expected_revision` / `If-Match` 乐观锁：400/428/409）、`GET /v1/channels/deliveries` 与 `POST /v1/channels/:channel/test`。
  - 通过 `ChannelStore`（memory-first + Drizzle `PGlite`/`PostgreSQL` 写穿）持久化 `channel_settings` 与 `channel_deliveries`，采用 per-owner 串行写穿队列与有界回执回填。
  - 实现 `egress.ts` 出网 SSRF 防护（拦截回环、IPv4-mapped IPv6、私网/CGNAT/链路本地/云元数据及内嵌凭据 URL）与 `secretHint` 短/长密钥脱敏。
- **Web Push 事件映射与去重加固（`server/src/push/sender.ts`）**：
  - 扩展 `payloadForEvent` 支持 `silent_push` 抑制、`connector` 线程 URL 路由、`unknown` / `reconcile_required` 运行提醒、`steward.brief_delivered` / `steward.nudge_sent` 专用标签，并将 `approval.created` 的 tag 细化为 `approval:<aggregate_ref>`。
  - 将 `PushPolicy` 改为通过 `WeakMap` 按 store 实例注册（`registerPushPolicy`），禁止全局单例回调覆盖；严格执行「只读去重检查 → `policy.shouldSend` 门控 → 通过后写去重/限流表」顺序，避免被免打扰或熔断拦截的事件在重放时被永久吞掉。
- **飞书 OpenAPI 出站传输与适配器（`server/src/connectors-office/feishu-transport.ts`、`feishu.ts`、`office-bridge.ts`）**：
  - 实现 `createFeishuOpenApiTransport`，支持 `tenant_access_token` 缓存与提前刷新、`receive_id_type` 自动推断、`sendMessage` / `createTask` / `createCalendarEvent` 出站、凭据环境变量回退（`LARES_FEISHU_*` → `PA_FEISHU_*` → `FEISHU_*`）及生产环境 `base_url` 禁回环校验。
  - 将网络异常、超时与 HTTP 5xx 统一映射为 `unknown` + `reconcile_required: true`（`POST /v1/connectors/feishu/outbound` 返回 HTTP `202`），严禁自动重发；通过 `channelsFor(control).feishuAdapterFor(owner)` 实现按实例与按 owner 隔离的凭据解析。
- **Steward 晨报/提醒联动与能力位（`server/src/steward/service.ts`、`server/src/core.ts`）**：
  - `generateBrief` 与 `nudge` 通过 `silent_push: true` 将完整正文仅发至应用内 `chat`，并异步非阻塞扇出计数级摘要至外部通道；`Brief.channels` 仅记录确认 `sent` 的通道，`Brief.delivery` 保留全量投递状态与原因。
  - 统一 `StewardService.nudgeQuiet` 与 `channel_settings.quiet_hours` 判定。
  - 在 `GET /v1/capabilities` 暴露 `features.notification_channels: true` 与 `features.feishu_outbound: true`。
- **共享契约、BFF 客户端与前端工作台 UI（`packages/contracts`、原 BFF 客户端、`apps/web`）**：
  - 新增 `lares.channels.v1`、`lares.channel_settings.v1`、`assistant.feishu_outbound.v1` 契约与 fail-closed 归一化函数（含 `parseCapabilities`、`normalizeChannelSettings`、`normalizeChannelStatusItem`、`normalizeChannelDeliveryRecord`、`normalizeFeishuOutboundResult`）。
  - 新增 `HttpChannelsTransport` 与确定性 `MockChannelsTransport`。
  - 在系统设置挂载 `ChannelsPanel`（6 态健康徽章、密钥 hint 留空保留/显式清除、HMAC 验签说明、428/409 错误处理、`unknown` 仅对账按钮）；在 `StewardPanel` 展示晨报多通道明细与仅对账提示；在 `StewardWizard` 增加可跳过的第 4 步通道配置；在 `StewardBriefCard` 锁屏遮蔽正文时仍清晰展示各通道送达角标。

## Non-Goals

- 不引入飞书多租户 OAuth 网页授权回跳流程或第三方商业消息队列中间件。
- 不修改已冻结的旧仓 `agent/personal-assistant` 或 `client/personal-assistant`。
- 不在外部通道（飞书、Webhook、Web Push）透传待办标题、晨报正文、聊天预览或运行摘要等敏感内容。
- 不对 `unknown` / `reconcile_required` 状态的外部投递或飞书出站执行自动重试。

## Compatibility & Rollback

- **向后兼容**：`channel_settings` 与 `channel_deliveries` 采用 `CREATE TABLE IF NOT EXISTS` 增量建表；既有 `StewardBrief` 无 `delivery` 字段时通过 `withDelivery` 保持 `channels` 兼容；未开启飞书/Webhook 时默认行为与此前一致。
- **能力位开关**：前端严格按 `capabilities.features.notification_channels === true` 与 `feishu_outbound === true` fail-closed 消费。
- **回滚方式**：可通过将 `channel_settings` 中对应通道设为 `enabled: false` 或开启 `killSwitches.notification` 立即阻断所有外发；代码层可通过回退 `channels`、`feishu-transport` 与前端面板提交恢复至纯 `in_app` / 旧版 `web_push` 行为。
