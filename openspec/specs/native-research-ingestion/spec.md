# native-research-ingestion Specification

## Purpose

让 owner 一次提交一段含多个来源的文本，取得可追溯的证据包，并看出哪些链接需要授权或未能读取。

## Requirements

### Requirement: 有界批量摄取与证据留存

控制面 SHALL 以 `POST /v1/research/batch-ingest` 接收 `ResearchBatchIngestRequestSchema`。请求须含非空 `raw_text` 或非空 `urls`；批次规范化去重后最多摄取 20 个来源，默认并发 4，显式并发允许 1–6。结果 SHALL 按 `ResearchBundleSchema` 返回 `lares.research_bundle.v1`，将证据固化为当前 owner 的工作区 Artifact。

#### Scenario: 一段文字包含八个不同来源和一个重复链接

- **WHEN** owner 从 Bot 或编队提交这段文字，其中一个来源无法访问
- **THEN** 批次只巡访八个规范化来源，保留每个 `ResearchSourceItemSchema` 的原始及规范化 URL、状态和采集时间。返回 `bundle_ref`、已持久化的 `artifact_ref`、`total_urls`、`ok_count` 和 `blocked_or_failed_count`，其余七项可继续用于决策。

#### Scenario: 请求超出摄取边界

- **WHEN** 客户端显式提交 21 项 `urls`、越界并发或同时缺少文本和 URL
- **THEN** 拒绝无效请求。对长帖中提取的链接应用 20 项上限，单个链接失败保留具体状态。

### Requirement: DNS 固定与访问挑战

所有出站读取 MUST 经过 `server/src/channels/egress.ts` 的 `resolveSafeOutboundUrl` 和 `pinnedOutboundRequest`。每一跳均校验 DNS 并连接已验证地址，禁止回环、私网、链路本地及元数据目标。每个请求 SHALL 限时至多 12 秒，文本正文至多 256 KiB。

#### Scenario: 公开 URL 重定向到被阻断目标

- **WHEN** 初始 URL 合法，下一跳的地址或 DNS 结果指向被禁网段
- **THEN** 在连接该目标前终止这一项，记录 `blocked_ssrf`，并继续处理其余来源。

#### Scenario: 来源要求认证或出现人机挑战

- **WHEN** 上游返回 401、拒绝访问的 403、登录页、CAPTCHA 或其他反机器人挑战
- **THEN** 停止读取并记录 `auth_or_challenge_required`；`guidance` 指引改用已授权的官方 API、RSS、Webhook 或 MCP。不得尝试绕过挑战或把挑战页作为调研证据。

### Requirement: 原生来源和可选搜索

摄取 SHALL 区分 `github_repo`、`web_page`、`rss_feed` 和 `dataset`，保留 `ok`、`auth_or_challenge_required`、`rate_limited`、`blocked_ssrf` 或 `failed`。原生只读工具为 `web_fetch`、`github_repo_inspect`、`web_search`；批量采集经 Tier-1 `research_batch_ingest` 调用。

#### Scenario: GitHub 限流或搜索服务未配置

- **WHEN** GitHub API 指明配额限制，或调用方请求未配置提供方的搜索
- **THEN** GitHub 项保留限流提示，可使用公开 README 作补充。未配置搜索返回 `search_provider_unconfigured` 并指引提供直连来源。均不得补造仓库元数据或搜索命中。

#### Scenario: 原生来源证据可供复核

- **WHEN** 成功取得仓库元数据、README、最新 Release、网页或 RSS/Atom 条目
- **THEN** 仓库项以 `github_meta` 保存已知元数据与可用的最新 Release，README 解码后截取至多 8 KB。网页正文剔除脚本、样式和导航；RSS/Atom 至多收录 25 项并保留来源链接。

### Requirement: 显式深挖和跨入口一致性

默认批次 SHALL 使用直接摄取。仅在显式 `deep_mode: true` 且预算允许时才派发 D1 隔离叶子补充研究，结果 SHALL 标明 `deep_mode_used`。CLI `pa research ingest <urls...>` 和 MCP `research.batch_ingest` SHALL 共享 owner、写锁及幂等规则。

#### Scenario: 用户从聊天芯片选用深度模式

- **WHEN** Bot 或编队输入含至少两个 URL，用户选择深度模式并提交
- **THEN** 有预算时，D1 叶子只读取委派上下文，将补充笔记附在对应来源的 `deep_notes`。没有实际运行深挖时，返回的 `deep_mode_used` 为假。
