# gemini-decision-core Specification

## Purpose

让 Bot 和自动化客户端用同一份素材回答一组概率判断、分类或评分问题。操作者可以检查 Google 凭据是否就绪，并从账本区分已确认用量和待对账消费。

## Requirements

### Requirement: 控制面的多模态决策入口

控制面 SHALL 向已认证的 owner 提供 `GET /v1/decisions/status` 和 `POST /v1/decisions/evaluate`，独立于 `vertical_media`。评估 SHALL 默认使用 `gemini-decision-1`，接受文本或由 `text`、`inline_data`、`file_uri`、`artifact_ref` 组成的输入，按 owner 解析已授权的素材，阻断敏感路径。

#### Scenario: 关闭媒体扩展后评估文档

- **WHEN** 已配置凭据的 owner 在媒体扩展关闭时查询状态并用自己的文档进行评估
- **THEN** 状态返回 `lares.gemini_decision_status.v1` 及 `vertical_media_enabled: false`，评估仍可使用通用决策路由。跨 owner 的 Artifact 不得发送给上游。

#### Scenario: 锁屏或预算不足时发起评估

- **WHEN** 调用方提交可能产生费用的评估
- **THEN** 控制面先检查设备写锁与适用的 workspace、team、bot、run 预算。锁屏返回 `423 Locked`，预算预检失败也须在上传或调用模型前停止。

### Requirement: 独立问题的类型与分批

每个公开请求的 `questions` SHALL 通过 `DecisionQuestionsMapSchema` 校验，包含 1–1,000 个带非空键的问题。`DecisionQuestionNoulSchema` 接受布尔概率题，`DecisionQuestionChoiceSchema` 接受单选题，`DecisionQuestionScoreSchema` 接受有序评分题。三者均要求非空 `instructions`，后两者还要求 `criteria` 含 2–255 个选项或分档。批处理客户端 MUST 在验证各批前拆分较大的工作集，向 `POST /v1beta/decisions` 每次并行提交最多 1,000 题。

#### Scenario: 批处理客户端收到 1,001 个不同题键

- **WHEN** 同一输入需要评估 1,001 个问题
- **THEN** 客户端分成至少两次合法请求，按原题键合并成功结果并累计各批已知用量。单个公开请求若直接携带空题集或 1,001 题，则校验失败。

#### Scenario: 读取一组混合题的判断依据

- **WHEN** 模型成功评估 `noul`、`choice` 和 `score` 三题
- **THEN** 每题均返回 0–1 的 `confidence`。`noul` 返回同名概率值，`choice` 返回所选键和 `probabilities`，`score` 返回数值和 `probabilities`，可附 `legend`。

### Requirement: Google BYOK 与 Files API 生命周期

控制面 SHALL 优先复用当前 owner 的 Google BYOK（`google`），其次读取服务进程的 `GEMINI_API_KEY`。状态 SHALL 只暴露凭据来源和脱敏的 `key_hint`。大素材经 Gemini Files API 上传，控制面 MUST 跟踪本次创建的远端文件并在评估结束时自动清理。

#### Scenario: 凭据选择和脱敏

- **WHEN** 同时存在 owner 的 Google key 和服务端环境凭据
- **THEN** 状态标识 `source: byok_google`。只有环境凭据时标识 `env_gemini`，均缺失时返回 `unconfigured` 和 `ready: false`。响应、错误、日志和客户端投影均不含明文 key。

#### Scenario: 上传成功后评估中断

- **WHEN** 本次上传取得文件名，随后轮询或评估成功、失败、超时或被取消
- **THEN** 仅在文件为 `ACTIVE` 后以 `file_uri` 评估。所有上述退出路径均尝试 `DELETE /v1beta/{file_name}`。删除失败留下脱敏告警，调用方提供的既有文件不因本次评估被删除。

### Requirement: 零输出 Token 与三态消费记账

控制面 SHALL 按批记录 `ok`、`failed` 或 `unknown`。上游的 `candidatesTokenCount = 0` 表示仅按输入 Token 计费，Lares 用量投影使用 `usage.candidates_token_count`。MUST 保留已确认的输入用量和未决消费，不得把未知金额写为零。

#### Scenario: 成功评估或确定请求未计费

- **WHEN** 上游确认成功，或控制面能确定某批未产生消费
- **THEN** 成功时记录 `ok`，以 `lares.gemini_decision_eval.v1` 返回 `results`、`usage`、`batches` 和 `latency_ms`。确定失败且未计费时记录 `failed` 并返回结构化错误。评估响应的 `outcome` 只接受 `ok` 或 `unknown`。

#### Scenario: 后一批发出后超时

- **WHEN** 前一批已返回用量，后一批发出后断流，无法核实消费
- **THEN** 保留前一批的已知消费，将后一批记为 `unknown` 并等待对账。客户端不得自动重发该批或把已知小计展示为整次任务的确定总额。

### Requirement: Bot、CLI 与 MCP 共用评估语义

原生 Bot SHALL 提供 Tier-1 工具 `decision_evaluate`。CLI SHALL 提供 `pa decision status` 与 `pa decision evaluate`。MCP SHALL 通过 `pa.search` 发现并由 `pa.execute` 调用 `decision.status` 和 `decision.evaluate`。各入口 MUST 共用 owner、锁屏、预算、凭据脱敏和三态记账规则。

#### Scenario: 自动化调用方读取状态再评估

- **WHEN** 调用方通过 CLI 或 MCP 查询就绪状态并提交带题键的评估
- **THEN** 状态包含 `ready` 和 `max_questions_per_pass`，成功结果能按原题键读取。CLI 的 `--json` 与 `--agent` 从同一结果生成，Bot 或 MCP 调用也不能绕过写锁。
