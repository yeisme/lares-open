# opportunity-matrix-and-venture-launch Specification

## Purpose

让 owner 依据来源、个人偏好和可调权重挑选值得执行的机会，审阅资源清单后一次创建可追踪的业务及其工作区回执。

## Requirements

### Requirement: 基于证据与授权画像的矩阵

控制面 SHALL 接受 `POST /v1/research/opportunity-matrix` 的 `bundle_ref` 或内联 `raw_text` / `urls`，在 owner 范围内生成 `OpportunityMatrixSchema`（`lares.opportunity_matrix.v1`）。仅非无痕会话可读取并注入当前 owner 的 `user_core`。每个 `OpportunityCandidateSchema` SHALL 包含来源、各维得分、置信度、理由与执行计划。

#### Scenario: 在无痕会话用现有证据包生成矩阵

- **WHEN** owner 传入属于自己的 `bundle_ref` 和 `incognito: true`
- **THEN** 全程不读取或注入 `user_core`，返回 `personalized_with_memory: false`，保留 `source_urls`。通过 `GET /v1/research/matrices` 和 `GET /v1/research/matrices/:ref` 只可读取本 owner 的矩阵。

### Requirement: 评分引擎、权重与交互重排

系统 SHALL 优先使用 Gemini Decision 1 并行评分（`gemini_decision_1`），无 Google 凭据时按活跃 BYOK LLM 的结构化 JSON 评分（`byok_llm_json`）；均未配置时可使用明确标示的 `heuristic_fallback`。矩阵 SHALL 记录引擎、`estimated_input_tokens`、`estimated_output_tokens` 和 `top_pick_ids`。

#### Scenario: 模型或本地证据参与评分

- **WHEN** owner 用 `pa research rank <bundle_ref>` 或 MCP `research.opportunity_matrix` 提交证据
- **THEN** Gemini Decision 1 每批最多 1,000 题，输出 Token 为 0，保留输入估算；BYOK JSON 返回对应引擎与估算。确定性本地评分标明零模型用量。

#### Scenario: 在聊天卡片调高启动成本优势的权重

- **WHEN** 用户在 `OpportunityMatrixCard` 修改 0–100 的维度权重
- **THEN** 卡片使用 `computeWeightedOpportunityScore` 对已有的 1–5 分本地重排，无需再次调模型。默认 `startup_cost`、`tech_barrier`、`monetization_ease`、`personal_fit` 权重依次为 25、25、30、20；默认展示前三项，候选不足三项时仅展示已有项。每项保留引用、置信度和执行计划。

### Requirement: Tier-2 预览与原子幂等孵化

`POST /v1/ventures/preview` SHALL 按 owner 的 `matrix_ref`、`candidate_id` 和选项返回 `lares.venture_launch_preview.v1` 及 `approval_digest`，预览不创建业务资源。`POST /v1/ventures/launch` MUST 经过 Tier-2 确认，要求 `confirmed: true`、设备可写和 `Idempotency-Key`，将创建的对象及 `lares.venture_launch_receipt.v1` 原子持久化。CLI `pa venture preview`、`pa venture launch` 和 MCP `venture.preview`、`venture.launch` 共用此门禁。

#### Scenario: 从重排后的卡片预览并确认

- **WHEN** owner 点击「一键孵化为数字业务」并核对预览中的 Goal、任务、Bot、可选编队、哨兵与例行任务
- **THEN** 确认当前方案后返回 `venture_ref`、`goal_ref`、DAG 的 `todo_refs`、`bot_ref`、可选 `team_ref`、`watch_refs`、`routine_refs` 及蓝图 `artifact_ref`，均指向同一 owner 的真实对象。创建中途失败须回滚整次写入。

#### Scenario: 未确认、设备锁定或重复提交

- **WHEN** 请求缺少确认、幂等键，或设备已锁定
- **THEN** 在创建资源前拒绝；锁定时返回 `423 Locked`。已成功的同一 owner、同键同载荷请求在可写时并发或重放均返回原回执。响应未知时用 `GET /v1/ventures` 核对原 `idempotency_key`。

### Requirement: 七套官方商业 Pack

资产页 SHALL 在现有三套基础上提供四套新增的 `lares.pack.v1` 配置包，使用既有的预览和导入流程。研究、自动化和 Pack 入口 MUST 保持 ADR 0010 的 5+1 顶级导航。

#### Scenario: 在资产页选择一套业务起点

- **WHEN** owner 打开 `/assets?tab=packs` 查看七套官方配置
- **THEN** 新增项包含 `pack_side_hustle_scout`、`pack_price_deal_sentinel`、`pack_remote_job_radar`、`pack_quant_data_brief`。用户可先核对角色、技能、例行任务再确认导入。
