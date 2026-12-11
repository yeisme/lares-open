# 多链证据、机会排序、变更哨兵与孵化设计

## 从来源到可复核的证据

控制面通过 `POST /v1/research/batch-ingest` 接收 `raw_text` 或 `urls`，规范化并去重，最多处理 20 个 URL。默认并发池为 4，显式 `concurrency` 可取 1–6。每个来源单独结束，失败也进入 `ResearchBundleSchema` 的 `items`。证据 Markdown 存入 owner 工作区；矩阵通过 `bundle_ref` 引用同一批次。默认只需一次批量工具调用，开启 `deep_mode` 后才在预算内派发 D1 隔离叶子补充 `deep_notes`，用 `deep_mode_used` 反映实际执行。[共享契约](../../../packages/contracts/src/research-watch-venture.ts)

所有出站抓取与哨兵 Webhook 都复用 `egress.ts`。用 `resolveSafeOutboundUrl` 校验目标及全部 DNS 结果，再由 `pinnedOutboundRequest` 连接已校验的地址。每次重定向都重新解析、校验和固定目标；回环、私网、链路本地和云元数据地址均阻断。采集的单请求超时上限为 12 秒，单份文本正文最多 256 KiB。遇 401、登录墙、403 访问挑战、Turnstile 或 CAPTCHA，返回 `auth_or_challenge_required`，给出授权 API、RSS、Webhook 或 MCP 的接入指引并停止抓取。[出站实现](../../../server/src/channels/egress.ts)

GitHub REST 提供仓库元数据、README 和最新 Release；README 解码后最多取 8 KB。已识别的 API 配额限制可读取公开 README，并保留限流提示。网页提取正文，RSS 2.0 / Atom 最多取 25 项。直接链接无需搜索凭据；配置 Tavily、Firecrawl、Brave 或 SearXNG 后可增强搜索，缺少配置返回 `search_provider_unconfigured`。

## 打分、画像与重排

`POST /v1/research/opportunity-matrix` 接受已有证据包，也可先摄取请求内的文本或 URL。只在非无痕会话读取当前 owner 的 `user_core`，以 `personalized_with_memory` 记录是否实际使用。Google 决策配置就绪时，`GeminiDecisionsClient` 批量向 `POST /v1beta/decisions` 提交候选项的 1–5 分 `score` 与适合单人执行的 `noul` 问题，每批最多 1,000 题。该引擎的输出 Token 为 0，输入仍有成本。无 Google 凭据时使用活跃 BYOK LLM 返回结构化 JSON；两者均未配置时可使用公开证据上的确定性评分。矩阵记录 `scoring_engine` 和输入、输出 Token 估算。

默认按启动成本优势、上手门槛友好度、变现路径清晰度、个人画像匹配度加权，权重依次为 25、25、30、20。分数越高表示越有利。`computeWeightedOpportunityScore` 按有分值且权重为正的维度求加权平均，保留两位小数，无有效权重时返回 0。每项保留 `source_urls`、`confidence`、`rationale` 与 `execution_plan`。服务端保存原矩阵与 `top_pick_ids`；卡片调权只在本地重排，选择始终通过 `candidate_id` 传给孵化预览。

## 先做确定性巡检，再决定是否唤醒

调度器按 owner 检查到期且活跃的规则，约束并发与 `max_checks_per_hour`。网页以 ETag 或 Last-Modified 作条件请求，并比较规范化正文的 SHA-256；GitHub 比对 Release 标签及发布时间，RSS 比对 GUID/链接差集，JSON 阈值通过受限的点路径（如 `data.price`）读取。路径解析禁止 `eval` 及原型链访问。304 或无差量写入零 Token 回执。认证挑战、出站阻断和巡检失败各自保留状态。

有真实变化时才检查冷却期、设备锁以及可选的 `on_change.semantic_filter_prompt`。启用过滤且 Gemini Decision 1 就绪时，以 `noul` 概率与 `on_change.semantic_min_prob` 比较。命中后按配置通知飞书、Telegram 或 WebPush，唤醒 Bot/Team，或向 n8n 的 `on_change.outbound_webhook_url` 发送带 HMAC 签名的 `X-Lares-Signature`。n8n 验签后再运行工作流。反向联动可使用已授权的 Routine Webhook；入站凭据和出站签名分别配置。每次巡检用 `WatchCheckReceiptSchema` 记录判断及已派发动作。

## 按预览原子孵化

1. `POST /v1/ventures/preview` 在 owner 范围解析 `matrix_ref`、`candidate_id` 及所选选项，生成 `approval_digest` 和资源清单供 Tier-2 审阅。预览不创建业务资源。
2. `POST /v1/ventures/launch` 校验当前预览、`confirmed: true`、设备写锁和 `Idempotency-Key`。客户端回传预览摘要；请求 schema 中 `approval_digest` 为可选字段。提供的摘要与当前预览不符时重新预览。设备锁定返回 `423 Locked`。
3. 同一原子提交创建 Goal、DAG Todo、专属 Bot、选配编队、哨兵及例行任务，并持久化蓝图 Artifact 和 `lares.venture_launch_receipt.v1`。并发的同 owner、同键同载荷请求取得同一回执；失败回滚。响应丢失时，先从 `GET /v1/ventures` 按原键核对回执，避免重新创建。

## 工作台与商业配置包

遵循 ADR 0010 的 5+1 导航。Bot 1:1 与编队输入框识别至少两个 URL，点击芯片启动研究。聊天内联 `OpportunityMatrixCard` 展示权重、引用、前三项与单个孵化主按钮。`/agents?mode=automation` 用表单配置哨兵、暂停或恢复并查看巡检回执。`/assets?tab=packs` 在已有三包旁提供副业调研、选品哨兵、远程岗位与量化简报四包。实时服务不可用时展示错误；演示数据只在显式 `?mode=mock` 下展示。[ADR 0010](../../../docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md) · [使用指南](../../../docs/USER_GUIDE_UPGRADE.md)
