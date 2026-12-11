## ADDED Requirements

### Requirement: ChannelGateway and ConnectorRegistry SHALL converge legacy stacks under lares.connector.v2
控制面 SHALL 将 `server/src/connectors.ts`、`server/src/connectors-office/` 与 `server/src/channels/` 收敛为 `ChannelGateway` + `ConnectorRegistry`（在原模块保留兼容门面），对齐 `packages/contracts/src/connectors-v2.ts:21-33` 10 态 `CONNECTOR_HEALTH_STATES`（`ready`、`unconfigured`、`unauthorized`、`expired_token`、`rate_limited`、`degraded`、`unreachable`、`reconcile_required`、`disabled`、`unknown`）。

#### Scenario: GET /v1/connectors returns pure lares.connector.v2 records
- **WHEN** 客户端请求 `GET /v1/connectors`（经 `channels/connector-routes.ts:61` 与 `http/server.ts:1374-1388` 修复后）
- **THEN** 控制面 SHALL 返回纯净的 `{ schema: 'lares.connector.v2', items, total }`
- **AND** 响应 SHALL NOT 混拼 `control.listConnectors(owner)` 旧格式数组

#### Scenario: Office connector status is computed dynamically from real credentials and probe state
- **WHEN** `ConnectorRegistry` 评估 `cn_wecom_stream`、`cn_dingtalk_stream`、`cn_slack_socket` 或 `fw_webhook`（消除 `connectors-office/index.ts:85-89` 硬编码）
- **THEN** 返回状态 MUST 属于 10 态 `CONNECTOR_HEALTH_STATES` 并由真实凭据与探针状态决定
- **AND** 缺乏配置时 SHALL 返回规范态 `'unconfigured'`（非旧枚举 `'not_configured'`）

### Requirement: ChannelGateway SHALL enforce egress DNS pinning, 429 circuit breaking, and unknown-on-timeout
`ChannelGateway` 出站 MUST 经 `server/src/channels/egress.ts` 执行单次 DNS 校验（`resolveSafeOutboundUrl` 阻断私网/回环/元数据 IP）与固定地址出网（`pinnedOutboundRequest`，生产环境忽略私网开关），实施 429 熔断，并将超时或 5xx 投递置为 `unknown` + `reconcile_required`（禁止自动重试）。

#### Scenario: SSRF private IP or DNS rebinding is blocked fail-closed
- **WHEN** 外部 Webhook 或连接器目标域名解析到私网、回环（`127.0.0.0/8`、`[::1]`）或云元数据地址（`169.254.169.254`）
- **THEN** `egress.ts` SHALL 拒绝建连并抛出阻断错误，SHALL NOT 在发送阶段重新解析 DNS

#### Scenario: Outbound timeout or 5xx enters reconcile_required without retry
- **WHEN** 外部通道投递遭遇超时或 5xx 响应（或触发 429 速率限制）
- **THEN** 超时/5xx SHALL 将投递记为 `unknown` 且连接器健康态转为 `reconcile_required`（禁止自动重发）；429 SHALL 熔断并记录 `retry_after_ms`

### Requirement: ChannelGateway SHALL support configurable dlp_mode with deviceLocked fallback to count_only
外部通道隐私策略 SHALL 升级为按连接器可配置的 `dlp_mode`（`count_only`、`redacted_summary`、`scoped_full`），取代 `server/src/channels/service.ts:5` 硬编码仅计数锁；当 `control.store.deviceLocked === true` 时 MUST 强制降级为 `count_only`。

#### Scenario: deviceLocked forces dlp_mode downgrade to count_only
- **WHEN** 某连接器配置 `dlp_mode: 'scoped_full'` 或 `'redacted_summary'`，且触发出站投递时 `control.store.deviceLocked === true`
- **THEN** `ChannelGateway` SHALL 强制将本次出站内容降级为 `count_only`（或按锁屏策略跳过并写审计），SHALL NOT 外发任何正文、标题或敏感路径

### Requirement: Frontend connectors and inbox surfaces SHALL converge into /connectors and /inbox
前端 SHALL 将 `apps/web/src/pages/system/` 中重复的 `ConnectorsPanel`、`ChannelsPanel` 与 `TelegramBridgePanel` 收归 `/connectors`（`ConnectorsPage.tsx`），并将收件箱分诊收敛至统一 `/inbox`（扩展 `packages/api-client/src/inbox-api.ts` 补齐 `postInboxAction` 与收件箱读写传输方法，使 `OmnichannelInbox.tsx` 彻底改用 `@pa/api-client`），保留 `InboxView.tsx` 与 `NeedsYouStrip.tsx` 作为指向 `/inbox` 的薄兼容嵌入组件。

#### Scenario: SystemPage delegates connector configuration to /connectors
- **WHEN** 用户访问 `/system`
- **THEN** 页面 SHALL NOT 渲染独立且与 `/connectors` 重复的渠道/连接器编辑面板，而 SHALL 提供跳转 `/connectors` 的入口

#### Scenario: OmnichannelInbox consumes typed transport and NeedsYouStrip embeds cleanly
- **WHEN** `/inbox` 加载并渲染全渠道收件箱或工作区顶栏挂载 `NeedsYouStrip`
- **THEN** `OmnichannelInbox.tsx` SHALL 通过 `@pa/api-client`（`packages/api-client/src/inbox-api.ts`）发起全部请求，彻底消除 L68 与 L377 裸 `fetch('/v1/inbox...')` 调用，且 `NeedsYouStrip` / `InboxView` SHALL 保持既有导出名并将交互跳转统一指向 `/inbox`
