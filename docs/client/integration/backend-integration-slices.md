status: superseded
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# 真实控制面对接切片计划

状态：`INTEGRATION_PENDING`（本文只做 owner 定位与切片排序，不含任何联调结果）。

## 1. Owner 结论

控制面 / BFF 的 owner 是 **`agent/personal-assistant`**（Bun + TypeScript + Drizzle + PostgreSQL）。

证据：
- `agent/personal-assistant/AGENTS.md` 首段声明本项目是 Personal Assistant「唯一控制面 owner」。
- `agent/personal-assistant/src/core.ts`：`capabilities()`（约 966 行）产出 `assistant.capabilities.v1`；`schema: 'assistant.ui_snapshot.v1'`（约 3694 行）为 `ui_snapshot` 投影；约 6232 行为 SSE 游标过期后要求重取 `ui_snapshot`。
- `agent/personal-assistant/src/main.ts`：默认监听端口 28878。
- 上游根级合同：`openspec/changes/personal-assistant-platform-v1/`、`personal-assistant-hermes-bot-surfaces-v1/`、`personal-assistant-agents-audit-v1/` 等；owner 内另有 `agent/personal-assistant/openspec/changes/`。
- 客户端 `AGENTS.md` 已写明客户端不拥有这些真源，只消费。

## 2. 当前已声明的 capability

按 `agent/personal-assistant/src/core.ts` 的 `capabilities()` 源码读取（本机探测：开发实例 28879 未监听；28878 的 `/v1/capabilities` 无凭据返回 401，未带凭据，故以源码为准）。

已声明为 `true`：`goals`、`observations`、`runs`、`approvals`、`commitments`、`archive`、`herdr_projection`、`events`、`agent_teams`、`subagents`、`bot_chat_history`、`bot_create`、`bot_appearance`、`run_steps`、`artifacts`、`runtimes`、`slash_commands`、`todos`、`connectors`、`artifact_upload`、`chat_attachments`、`bot_model_asset`、`herdr_core`、`worktrees`、`checkpoints`、`attention_triage`，以及随 worker 开关的 `async_dispatch`、`async_worker_admission`；另有 `hermes_adapter`（字符串）。

**未声明（源码 grep 无任何命中）**：`usage_ledger`、`route_policies`、`stats_rollup`、`skills_registry`、`mcp_servers`、`bot_tools`、`connector_setup`。`src` 中也没有 `/v1/usage`、`/v1/route-policies`、`/v1/stats/rollup`、`/v1/skills`、`/v1/mcp-servers`、`/v1/connector-frameworks` 路由。

结论：本批客户端合同（`assistant.tooling.v1` 与用量账本）在 owner 侧全部缺失，客户端按 fail-closed 显示「控制面未提供…」，属预期。

## 3. 切片顺序

字段细节一律以 handoff 文档为准，此处不复制：
- 用量：[usage-routing-backend-handoff.md](./usage-routing-backend-handoff.md)
- 统计 / 工具：[tooling-stats-backend-handoff.md](./tooling-stats-backend-handoff.md)

通用前置：owner 每完成一个切片，才把对应 flag 在 `capabilities().features` 置 `true`；未实现不得提前声明。写入类端点遵守 `If-Match` / `Idempotency-Key` / `revision_conflict` / `writer_unavailable` 与审计记录规则。

### S1 用量账本：`GET /v1/usage` + `usage_ledger`
- 端点：`GET /v1/usage?since=<ISO>`，返回 `{ entries }`。
- 字段：`UsageEntry` 全表见用量 handoff；重点是速度 / Token 的可选字段（`input/output/cache_*/reasoning_tokens`、`ttft_ms`、`latency_ms`、`queue_ms`、`outcome`、`stream`）与 `cost_minor`+`currency`+`cost_state`。
- owner 侧改动：Hermes/Herdr 适配层记录每次模型请求并落库（Drizzle 迁移），提供按 `since` 的查询；条目 `at` 与 `ui_snapshot.generated_at` 同时钟源；至少保留 60 天。`unknown` 不带金额。
- 客户端验收：真实模式（不带 `?mode=mock`）打开 `#/stats?tab=usage` 与 `?tab=perf`，不再出现「控制面未提供用量账本」；速度 / Token 显示 n/N 覆盖；对应 `usage-routing` 单测与 e2e 在 mock 下保持绿。
- 风险：金额小数 / 币种混用；时钟不同源导致「今天」错位；缺字段被后端填 0（客户端会当真）；token 量大需分页或窗口上限。

### S2 统计汇总：`GET /v1/stats/rollup` + `stats_rollup`
- 端点：`GET /v1/stats/rollup`，返回 `days / breakdown / heatmap? / tools?`。
- 字段：见 tooling handoff 的 StatsDay / StatsBreakdownRow / StatsToolRow；含 `tool_calls`、`approvals`、`approval_wait_p50_ms`。
- owner 侧改动：从 ProductRun、Approval、Todo 事实源聚合（物化或实时）；`unknown` 绝不并入 `failed`；`heatmap` 必须严格 7×24；未统计字段省略而非 0。依赖 S1 的 token 数据与运行 / 审批表。
- 客户端验收：真实模式 `#/stats` 概览图表、功能统计、工具表有数据，「n/N 天有数」与后端实际覆盖一致。
- 风险：时区（热力图按本地星期 / 小时）；聚合成本；`unknown` 误归类。

### S3 Bot 工具策略：`GET/PATCH /v1/bots/{ref}/tools` + `bot_tools`
- 端点：读写工具策略，另有 `POST /v1/bots/{ref}/tools/suggest`。
- 字段：见 tooling handoff 的 Bot tools 一节。
- owner 侧改动：在 Bot 模型上增加带 `revision` 的工具策略；PATCH 校验 `If-Match`；suggest 只返回建议，不写入；每次写入落审计；受 writer kill-switch 控制。
- 客户端验收：真实模式 Agent 工作区「工具」页签（`#/bots?c=bot:<ref>&pane=tools`）能读出策略；修改后刷新持久；并发改动收到 `revision_conflict` 并提示；统计 · 审计日志出现对应条目。
- 风险：与运行时实际可用工具不一致（策略只声明、不强制）；多端写冲突；suggest 误当写入。

### S4 Skills / MCP / 连接器设置
- Flags：`skills_registry`、`mcp_servers`、`connector_setup`（建议分三个子切片，各自独立声明）。
- 端点：`/v1/skills`（GET/PATCH）、`/v1/mcp-servers`（GET/POST/PATCH/probe）、`/v1/connector-frameworks` 与 `/v1/connectors`（GET/POST/DELETE）。
- 字段：见 tooling handoff。
- owner 侧改动：注册表与 revision；MCP probe 只做受限探测；连接器创建要幂等；凭据不进 canonical state，只存引用（复用现有 `connectors` 能力与 `src/connectors.ts`）。
- 客户端验收：真实模式 `#/system?section=tools` 与 `section=connectors` 列表非空，写入带 `If-Match` / `Idempotency-Key`，无乐观更新。
- 风险：凭据与 raw payload 泄露；probe 的 SSRF 与超时；删除连接器对运行中任务的影响。

## 4. 已冻结的异步消费合同

### 4.1 Admission envelope

`agent/personal-assistant` 是 admission、Run、queue、event、projection 的唯一 owner；客户端只消费 HTTP/BFF 返回的公开合同。Team dispatch、Subagent spawn、Todo dispatch 的异步返回保留以下字段，不由客户端推断或改名：

- `admission_status`: `accepted` / `queued` / `replayed`；`accepted` 或 `queued` 不等于 `running`。
- `run_ref`、`queue_state`、`accepted_at`、`receipt_ref`。
- `poll_url`、`events_url`、`retry_after_ms`。
- replay 使用 `200`；新 queued admission 使用 `202`，并可带 `Location` / `Retry-After`。

### 4.2 状态、错误与恢复

- `unknown`、`reconcile_required` 是结果未知或需要对账，不映射为 `failed`，也不自动 respawn/retry。
- `queue_full`、`revision_conflict`、`idempotency_conflict`、`stale_effect_lease` 和 `reconcile_required` 必须保留后端 `code`、HTTP status、`retryable`、`recovery`、`correlation_id`；恢复动作由后端合同决定。
- 投影读取使用 `ETag` / `If-None-Match`；`304` 只复用同 URL 的缓存，错误不得回退到陈旧缓存。
- SSE 只是通知通道。断线、游标过期或恢复错误时，客户端先 snapshot，再用新 cursor 重连；取消订阅必须停止恢复。可靠状态以 snapshot + cursor 为准。
- Bot/Team interaction lane 的 unknown 只能由 owner-scoped reconcile/recovery 解锁；客户端不得自动重发原 turn。

### 4.3 当前验证边界

已验证：后端 182 个测试、1007 个断言，backend typecheck/check/verify；客户端 typecheck 与 29 个 unit 文件、246 个测试；disposable PostgreSQL migration/db-check、admission、双 worker claim 排他、outbox lease、原子 settle、projection version 1 和 stale settle fencing smoke。未运行 race。

仍为 `INTEGRATION_PENDING`：真实 HTTP/BFF 与客户端的 live 联调、客户端 EventSource 端到端恢复验收、PostgreSQL queue/outbox/event/projection 全量重启 hydration/recovery。服务端 `Last-Event-ID`、replay-before-subscribe 顺序和 cursor expired `410` 已有 owner HTTP 合同测试。当前已验证 canonical `assistant_runs` 在无 legacy snapshot 时可通过 `PostgresStore.open()` 恢复为 `accepted/queued` Run。无 `DATABASE_URL` 时 `bun run db:check` 按预期阻塞，不把 memory fake 或 source assertions 当作 live DB 证据。

## 5. 通用验收与注意

- 联调任务需显式标 `PHASE: INTEGRATION`，在 owner 与客户端分别跑各自测试，不顺手改对方合同。
- 每个切片先在 owner 补契约测试（对照 `packages/contracts` 的 schema），再开 flag。
- 仓库文档不记录内网地址与具体主机，联调实例信息留在部署机本地。
