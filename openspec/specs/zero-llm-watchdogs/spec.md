# zero-llm-watchdogs Specification

## Purpose

让 owner 用可审计的规则持续跟踪网页、版本、订阅源与阈值，只有符合条件的变化才通知成员或触发外部工作流。

## Requirements

### Requirement: Owner 范围的规则与调度

控制面 SHALL 在 `/v1/watchers` 创建、列出 `lares.watch_rule.v1`，在 `/v1/watchers/:ref` 查看或删除规则。规则采用 `WatchRuleCreateInputSchema` 和 `WatchRuleSchema`，状态为 `active` 或 `paused`。有界调度只处理到期的活跃规则，遵守 `interval_minutes` 和 `max_checks_per_hour`。写操作 MUST 检查设备锁和幂等键。

#### Scenario: 在自动化面板暂停并恢复一条规则

- **WHEN** owner 在 `/agents?mode=automation` 暂停规则，之后恢复并选择立即巡检
- **THEN** `POST /v1/watchers/:ref/toggle` 更新状态，暂停期间调度跳过该规则。恢复后通过 `POST /v1/watchers/:ref/check` 巡检，`GET /v1/watchers/:ref/receipts` 可读取本 owner 的回执。写锁生效时返回 `423 Locked`。

### Requirement: 四类确定性变更判定

巡检 SHALL 使用 DNS 固定和逐跳出站校验。`url_diff` 使用 ETag / Last-Modified 条件请求及规范化正文的 SHA-256，`github_release` 比对最新 Release 标签及发布时间，`rss_feed` 比对 GUID 或链接差集。`json_threshold` SHALL 用安全点路径读取字段，支持 `changed`、`lt`、`lte`、`gt`、`gte`、`eq` 和 `contains`。禁止执行表达式和访问原型链。

#### Scenario: 重复检查同一页面或订阅源

- **WHEN** 页面返回 304 或正文哈希相同，或 GitHub/RSS 来源没有新版本或新条目
- **THEN** 写入 `lares.watch_check_receipt.v1`，记录 `status: unchanged`、`llm_tokens_used: 0`、空 `actions_dispatched`，并递增 `zero_llm_unchanged_count`。即使配置了语义过滤也不调用模型。

#### Scenario: 数值条件或来源无法求值

- **WHEN** JSON 规则用 `condition.json_path` 读取 `data.price` 并用 `lt` 比较阈值
- **THEN** 只用实际观测到的值判断命中。路径非法、来源要求认证或命中 SSRF 时不派发动作，分别保留失败、`auth_or_challenge_required` 或 `blocked_ssrf` 回执。

### Requirement: 真实变化后的过滤与签名派发

真实变化 SHALL 经过 `cooldown_minutes` 与设备锁检查。可选的 `on_change.semantic_filter_prompt` 由就绪的 Gemini Decision 1 用 `noul` 评估，阈值取自 `on_change.semantic_min_prob`。放行后按 `notify_channels`、`wake_bot_ref`、`wake_team_ref` 或 `outbound_webhook_url` 派发已配置的动作。出站 Webhook MUST 通过出站目标校验并携带 HMAC 签名头 `X-Lares-Signature`。

#### Scenario: 冷却期内命中或语义概率低于阈值

- **WHEN** 来源出现真实变化，但仍在冷却期或未通过已启用的语义过滤
- **THEN** 回执分别标记 `changed_cooldown` 或 `changed_filtered_out`，保留已知的 `semantic_prob`，不发送通知、不唤醒成员、不触发 n8n。

#### Scenario: 通过筛选的变化交给 n8n

- **WHEN** 已解锁设备上的一条规则命中，且设置了 n8n 接收端
- **THEN** 向通过 DNS 固定校验的目标发送签名事件，接收端可验签。成功触发时回执标记 `changed_triggered`，列出实际派发的动作；结果不明时保留 `unknown` 并只读对账。

### Requirement: 管理入口与可见回执

Web 自动化页 SHALL 在既有 5+1 导航内展示类型、状态、上次巡检、无变化次数与最近回执。CLI SHALL 提供 `pa watch list`、`pa watch create`、`pa watch check`、`pa watch toggle`。MCP SHALL 通过 `pa.search` 发现 `watch.list`、`watch.create`、`watch.check`，并通过 `pa.execute` 执行。

#### Scenario: 自动化调用方核对巡检结果

- **WHEN** owner 查得一条规则的 `watch_ref`，据此执行巡检并打开回执
- **THEN** 各入口使用相同的 `check_ref` 和 `watch_ref` 关联同一次巡检，可核对状态、Token 和已派发动作；其它 owner 无法读取该规则或回执。
