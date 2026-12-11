# Pre-Flight 预算预扣、多 Provider 配额与哈希链审计规格

## ADDED Requirements

### Requirement: 四级 Pre-Flight 预算预扣账本 SHALL 原子执行 Reserve-Commit-Release
控制面 MUST 在每次 `Run` 或并发 DAG 扇出节点启动前，通过持久化的 `assistant_budget_reservations` 执行原子 `Reserve-Commit-Release`，按 `workspace / user / team / bot` 四级聚合软硬上限。任意层级预扣后超出硬上限 MUST 在启动前拒绝新任务；命中软上限 MUST 发出告警信号；Turn 结束后 MUST 按实际消耗结算并释放多余预扣额度；若上游未返回费用或用量数据，未结算预估额 MUST 保持冻结在 `held_unknown_minor`（`reconcile_required = 1`），绝不归零。

#### Scenario: 并发 DAG 扇出触发硬上限阻断
- **WHEN** 多个并发 DAG 分支同时调用 Pre-Flight 预扣，使累计 `committed + estimate` 超过所属 `team` 或 `workspace` 硬上限
- **THEN** 超限分支在发起上游模型调用前被原子拒绝（`budget_hard_limit_exceeded`），已成功预扣分支不受影响

#### Scenario: 上游缺失用量信息保持未知冻结
- **WHEN** 模型调用完成但响应体与流中未提供 token 或费用字段
- **THEN** 账本将本次预估额度转入 `held_unknown_minor` 并置 `reconcile_required = 1`，不将消费记为 `0`

### Requirement: 多 Provider 配额采集 SHALL 覆盖本地 CLI 与网关响应头
`node/internal/quota/quota.go` MUST 在保留 Codex 采集基础上扩展支持 Claude（`.claude`）、Pi（`.pi`）与 Gemini（`.gemini`）本地配额/限流窗口读取（严禁返回令牌或邮箱，单 Provider 缺失或损坏不得阻塞其他 Provider）；同时 `server/src/gateway/` MUST 从 OpenAI、Anthropic、Google 及 BYOK 兼容网关的 HTTP 响应头提取实时剩余速率限制并标为 `source: 'header'`。

#### Scenario: 节点上报多 Provider 本地配额与网关注入响应头配额
- **WHEN** `lares-node` 执行 `quota.Read` 且网关收到携带 `anthropic-ratelimit-tokens-remaining` 的上游响应
- **THEN** 控制面同时聚合节点 `measured` 多厂商窗口与网关 `header` 实时配额窗口，且节点采集不泄露任何认证令牌或用户邮箱

### Requirement: 审计账本 SHALL 维护可验证的哈希链并提供脱敏导出
`assistant_audit_entries` MUST 维护按租户单调递增的 `seq`、前序摘要 `prev_hash` 与当前确定性摘要 `entry_hash`。`server/src/audit/` [NEW] MUST 提供链完整性校验接口及 `/v1/audit/export`（支持 `JSONL` 与 `CSV`），所有导出内容在落盘或传输前 MUST 经过脱敏器剥离凭据、密钥与宿主机绝对路径，并在 `/system?section=stats` 呈现链校验状态与导出入口。

#### Scenario: 导出脱敏审计包与检测链篡改
- **WHEN** 管理员请求 `GET /v1/audit/export?format=jsonl` 且数据库某条历史审计摘要与前序链不匹配
- **THEN** 导出流对敏感凭据与路径完成脱敏，同时链校验摘要明确报告 `verified: false` 与首个断链 `seq`
