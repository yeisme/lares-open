# 任务清单：lares-steward-reach-v1

## 已完成条目

- [x] **1.1 [BACKEND] 通道设置、出网防护与 Drizzle 双模持久化 (`server/src/channels/`, `server/src/db/`)**
  - 实现 `schema.ts`（`channel_settings`、`channel_deliveries`）及 `db/schema.ts`、`db/migrate.ts` 增量建表、`main.ts` 启动挂载 `attachChannelDb`。
  - 实现 `store.ts`（memory-first + per-owner 串行写穿队列、`MAX_PENDING_PER_OWNER = 256` 有界背压、启动倒序限量加载 500 条）。
  - 实现 `egress.ts`（IPv4/IPv6 `[::1]`、`::ffff:0:0/96`、私网/CGNAT/云元数据/内嵌凭据 SSRF 防护）。
  - 实现 `service.ts` 与 `routes.ts`（`GET /v1/channels`、`GET/PUT /v1/channels/settings` 400/428/409、`GET /v1/channels/deliveries`、`POST /v1/channels/:channel/test`；隐私计数级摘要、`deviceLocked` 锁屏降级与审计、5m TTL+LRU 去重槽、飞书递增幂等序号、`secretHint` 脱敏、`WeakMap` 实例隔离）。

- [x] **1.2 [BACKEND] Web Push 事件映射、策略隔离与去重排序 (`server/src/push/sender.ts`)**
  - 扩展 `payloadForEvent`：支持 `silent_push` 抑制、`connector` 线程 URL、运行 `unknown`/`reconcile_required`、`steward.brief_delivered`、`steward.nudge_sent` 及 `approval:<aggregate_ref>` 独立 tag。
  - 修复顺序契约：只读去重/限流检查 → `policy.shouldSend` → 通过后写去重/限流表，被拦截事件仅经 `onDelivery` 记审计而不在重放窗口内被吞掉。
  - 通过 `WeakMap`（`registerPushPolicy`）按 `store` 实例隔离 `PushPolicy`，消除全局单例回调覆盖。

- [x] **1.3 [BACKEND] 飞书 OpenAPI 出站传输与适配器隔离 (`server/src/connectors-office/`, `server/src/office-bridge.ts`)**
  - 实现 `feishu-transport.ts`（`tenant_access_token` 缓存、`receive_id_type` 自动推断、`sendMessage`/`createTask`/`createCalendarEvent`、环境变量回退 `LARES_FEISHU_*` → `PA_FEISHU_*` → `FEISHU_*`、生产环境禁止 loopback `base_url`、`redirect: 'error'`、超时/5xx 映射 `timeout`）。
  - 实现 `feishu.ts` 动态凭据闭包求值与 LRU 有界 `receipts` 缓存；在 `office-bridge.ts` 将 `POST /v1/connectors/feishu/outbound` 接至 `channelsFor(control).feishuAdapterFor(owner)`，超时/5xx 返回 `202` + `status: 'unknown', reconcile_required: true`。

- [x] **1.4 [BACKEND] Steward 集成与 Capabilities 能力位 (`server/src/steward/service.ts`, `server/src/core.ts`, `server/src/http/server.ts`)**
  - `StewardService.generateBrief` 与 `nudge` 通过 `silent_push: true` 将完整正文仅投递至 `chat`，并异步非阻塞扇出计数级摘要；`applyBriefDelivery` 保证 `Brief.channels` 只收录 `sent` 通道、`Brief.delivery` 收录全量明细。
  - 统一 `StewardService.nudgeQuiet` 与 `channel_settings.quiet_hours`。
  - `GET /v1/capabilities` 声明 `notification_channels: true`、`feishu_outbound: true`；`http/server.ts` 挂载 `attachChannels(control)` 与 `dispatchChannelRoutes`。

- [x] **2.1 [CONTRACTS & BFF] 共享契约与 BFF 传输 (`packages/contracts/src/channels.ts`, `packages/contracts/src/index.ts`, `channels-api.ts (原 BFF 客户端)`, `steward-api.ts (原 BFF 客户端)`)**
  - 定义通道设置/状态/投递/晨报明细/飞书出站契约及 fail-closed 归一化器（`sanitizeSecretHint`、`parseChannelStatusState` → `degraded`、`parseChannelDeliveryStatus` → `unknown`、`parseCapabilities` 严格校验 `=== true`）。
  - 实现 `HttpChannelsTransport` 与 `MockChannelsTransport`（完整覆盖 428/400/409 与密钥留空保留/清除语义），并在 `steward-api.ts` 归一化 `Brief.delivery`。

- [x] **3.1 [FRONTEND] 系统设置与管家工作台 UI (`apps/web/src/pages/system/`, `apps/web/src/pages/dispatch/`, `apps/web/src/lib/channels.ts`)**
  - 实现并在 `SystemPage` 挂载 `ChannelsPanel`：展示 4 通道 6 态健康徽章与 24h 统计、`degraded`/`unknown` 仅提供刷新对账按钮、飞书/Webhook 密钥留空保留与显式清除、HMAC 验签说明、免打扰配置与 409/428 提示。
  - 更新 `StewardPanel` 展示晨报多通道投递明细与「对账核实（不重发）」提示；更新 `StewardWizard` 增加可跳过的第 4 步（Web Push / 飞书快捷配置）；更新 `StewardBriefCard` 在锁屏遮蔽正文与事项标题时仍清晰显示多通道送达角标。

- [x] **4.1 [TESTS] 后端与前端单元测试 (`server/tests/`, `apps/web/tests/unit/`)**
  - `server/tests/channels/channels.test.ts`：覆盖 revision 400/428/409、短/长密钥脱敏、owner 隔离、SSRF 全网段拦截、隐私计数摘要铁律、锁屏审计、Steward 非阻塞与诚实 `Brief.channels`、去重与飞书序号递增、PGlite 重启持久化。
  - `server/tests/push/push-events-dedupe.test.ts`：覆盖事件映射、`approval:<ref>` 独立 tag、`event_id`/`dedupe_key` 去重、`shouldSend` 先于去重写表、多 `ControlPlane` 策略隔离。
  - `server/tests/connectors-feishu-transport.test.ts`：覆盖 `receive_id_type` 推断、`tenant_access_token` 缓存、生产环境 loopback 禁用、5xx/异常映射 202 `unknown`、per-owner 凭据隔离。
  - `apps/web/tests/unit/channels-panel.test.tsx`：覆盖能力位 fail-closed、契约密钥防泄露、`HttpChannelsTransport`/`MockChannelsTransport`、`ChannelsPanel` 保存/留空/清除/409/428/6 态渲染、`StewardPanel` `unknown` 无重试按钮、`StewardWizard` 第 4 步跳过、`StewardBriefCard` 锁屏角标展示。

- [x] **5.1 [DOCS] 补建 OpenSpec 变更集与环境变量文档 (`openspec/changes/lares-steward-reach-v1/`, `docs/development.md`)**
  - 补齐 `proposal.md`、`design.md`、`tasks.md`、`specs/lares-steward-reach/spec.md` 与 `.openspec.yaml`。
  - 在 `docs/development.md` 记录飞书出站与通知通道环境变量（`LARES_FEISHU_*` → `PA_FEISHU_*` 命名回退规则与用途说明，不含任何真实密钥）。

## 未完成条目（及原因）

- [x] **6.2 [VERIFY] `bun run verify` 全量构建与脱敏证据包生成**
  - 已完成：`bun run verify` 九个 gate（typecheck / lint / test-server / test-client / test-go / build / e2e-axe-matrix / openspec-all / skills-profile）全部 exit code 0，脱敏证据包见 `temp/integration-test-runs/2026-11-14T19-38-28-441Z-901979d3/`（含 `summary.json`、`command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/`）。全程未执行任何 `-race` 检测。
- [x] **6.1 [E2E] Playwright 通道设置与晨报多通道端到端测试**
  - 已完成：`e2e-axe-matrix` gate 现跑 5 个 spec，合计 **39 passed**（约 3.3 分钟）：`lares-ia`(10) + `lares-daily-v4`(9) + `channels`(6) + `steward`(5) + `steward-daily`(9)；此前 `steward` / `steward-daily` 不在门禁内，本轮补入。
  - 已完成：把 `seriousAxe` 的 `document.getAnimations()` 等待从无界改为 5s 有界 + `catch`（`steward.spec.ts`、`steward-daily.spec.ts`、`channels.spec.ts`、`lares-ia.spec.ts`、`lares-daily-v4.spec.ts`），修复 `steward-daily` D4 曾出现的 30s 超时 flake，且 axe 断言本身不被跳过或吞掉。
  - 已完成：`apps/web/tests/e2e/channels.spec.ts` 六个用例（C1 四通道状态/统计/版本、C2 草稿与 `revision` 乐观锁保存语义、C3 飞书子块与密钥永不回显、C4 晨报卡通道角标、C5 通道与管家分区可达 + axe 零 serious/critical、C6 390 宽度无横向溢出），并纳入 `scripts/run-verification.mjs` 的 `e2e-axe-matrix` gate。
  - 顺带修复真实无障碍缺陷：`ChannelsPanel` 六个开关的 `aria-label` 未包含可见状态文本（axe `label-content-name-mismatch`），已改为包含开/关文案。
- [ ] **6.3 [LIVE] 真实飞书开放平台租户端点联调验收**
  - 原因：当前飞书出站传输层与通道扇出通过本地 mock HTTP/`fetchImpl` 完成协议、幂等与 5xx/`timeout` 状态机验证，尚未在拥有真实企业飞书自建应用密钥的环境下执行外网实发联调。
