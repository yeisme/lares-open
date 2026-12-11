status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Lares v4 前端对接契约单（多模态生图/生视频、场景剧组、动态 Pane 与商业化底座）

> **状态**：后端已于 `agent/personal-assistant` 落地并通过单测与 PGlite 持久化验收；`client/personal-assistant` 保持 **0 文件改动**，供前端 Agent 按本契约无冲突接入。
> **能力位（`GET /v1/capabilities` -> `features`）**：
> - `multimodal_media_v1: true`
> - `scenario_crews_v1: true`
> - `adaptive_pane_deck_v1: true`
> - `commerce_entitlements_v1: true`

---

## 一、设计目标与交互映射（对齐 Grok Bot 1.0 / Manus 2.0 / Lovart 实测结论）

1. **同线程生图与双轨生视频（Imagine Inline + 右栏候选对比）**
   - 生图默认归一化至 `openai/gpt-image-2.5-sunburst`（`quality: "high"`，强制像素画布如竖屏漫剧 `1152x2048`，严禁传 `2k` 或本机 `/Users/...` 文件路径；参考图仅接受 `eikona://artifact/<id>` 或已上传 `art_<id>`）。
   - 支持 `mode: "compare_3"` 一次产出 3 张候选并调用 `adopt` 选定胜出图，自动进入会话 `Artifact` 库。
   - 生视频支持日常轻量 `aigora_gateway`（T2V / I2V）与漫剧镜头绑定 `scaena_shot`（自动返回 `solocut_bundle_ref` 供精剪交接）。遇到上游超时进入 `status: "unknown"`（`reconcile_required: true`），**前端严禁渲染普通重试按钮**，只渲染单步「对账（Reconcile）」按钮。
2. **三大高频工作场景与「第 4 镜防漂移」门禁**
   - **漫剧剧组（`lares-scenario-manga-drama` / `manga-drama-crew`）**：未调用 `POST /v1/crews/sessions/:ref/anchors/:anchorId/freeze` 冻结全部 `lead` 角色锚点前，批量生视频接口返回 `409 character_anchor_unfrozen`；成片后可调用 `POST /v1/crews/sessions/:ref/shots/:shotId/reroll` 仅重抽单镜的 `video_clip | still_frame | voiceover | dialogue`，不影响其它镜头。
   - **剧本编剧室（`lares-scenario-screenplay` / `script-writers-room`）**：节拍树 `beats[]` + `canvas_collab` 块级 Hunk 审稿 + `/v1/playbooks/skillify` 一键沉淀声明式 `SKILL.md`、`PromptApp` 与 `TasteRule`。
   - **日常办公主动推进（`lares-scenario-office-autopilot` / `executive-office-loop`）**：`POST /v1/proactive/scan` 在空间日预算未耗尽时扫描到期承诺与观察信号生成 `pending` 草稿；`POST /v1/office/egress-preflight` 在外发前拦截财务金额、个人隐私与密钥，返回脱敏文本与 Tier 2/3 审批等级。
3. **Cascade 按需挂载右栏（`assistant.pane_deck.v1`）与常驻四维 HUD**
   - 切换会话时请求 `GET /v1/threads/:kind/:ref/pane-deck`，后端按当前会话上下文返回 `recommended_pane`：
     - `bot_profile_compact`（普通对话轻量态）
     - `storyboard_cast`（漫剧/多模态态：顶部角色锚点槽 + 下方分镜条）
     - `script_outline_diff`（剧本/长文态：分场节拍 + Hunk Diff）
     - `live_webapp_sandbox`（动态网页态：**必须使用 `<iframe sandbox="allow-scripts">`，严禁添加 `allow-same-origin`**，通过 `postMessage({ channel: "lares:data-feed", payload })` 单向注入只读数据）。
   - `ambient_hud` 常驻提供四维状态：`grounding`（记忆与时序事实溯源）、`budget_and_credits`（未知余额恒为 `null`，**前端绝不可将 `null` 渲染为 `0`**）、`agent_team_pulse`（子任务深度、待批数、4 轮熔断上限）、`ecosystem_readiness`。
4. **双轨商业化预检（本地 BYOK 免费 + 云端四档订阅与闲时半价算力包）**
   - 发起高消耗任务（`image_compare_3`、`1080p` 视频、漫剧整集渲染）前先调 `POST /v1/commerce/quote` 展示 `fast_credits` 与 `off_peak_credits`（闲时 5 折）；当 `budget_guard_action === "require_confirm"` 时弹窗确认后带 `confirmed: true` 提交。

---

## 二、REST 与 SSE 接口清单

### 1. 多模态媒体任务（`/v1/media/*`）
| 方法 | 路径 | 幂等键 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/v1/media/jobs` | 否 | 列出当前用户的生图/生视频任务（锁屏自动脱敏 `prompt`） |
| `POST` | `/v1/media/jobs` | **必填** `Idempotency-Key` | 提交 `image` / `video_t2v` / `video_i2v` 任务 |
| `GET` | `/v1/media/jobs/:jobRef` | 否 | 查询单个媒体任务状态、候选列表与 `artifact_refs` |
| `POST` | `/v1/media/jobs/:jobRef/reconcile` | 否 | 对 `unknown` 状态任务执行单步上游对账 |
| `POST` | `/v1/media/jobs/:jobRef/adopt` | 否 | 选定三候选对比中的胜出项 `{ "candidate_id": "cand_2" }` |

### 2. 场景矩阵、剧组会话、主动推进与技能提炼
| 方法 | 路径 | 幂等键 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/v1/scenarios/matrix` | 否 | 获取三大官方场景矩阵及门禁元数据 |
| `GET` | `/v1/crews/sessions?thread_kind=&thread_ref=` | 否 | 按会话过滤剧组工程状态 |
| `POST` | `/v1/crews/sessions` | 否 | 创建漫剧/剧本/办公剧组会话 |
| `GET` | `/v1/crews/sessions/:sessionRef` | 否 | 读取剧组角色锚点与分镜槽位详情 |
| `POST` | `/v1/crews/sessions/:sessionRef/anchors/:anchorId/freeze` | 否 | 冻结角色锚点 `{ "reference_uri": "eikona://artifact/..." }` |
| `POST` | `/v1/crews/sessions/:sessionRef/render-batch` | 否 | 整集渲染（主角未冻结时返回 `409 character_anchor_unfrozen`） |
| `POST` | `/v1/crews/sessions/:sessionRef/shots/:shotId/reroll` | 否 | 单槽位局部重抽 `{ "slot": "video_clip" \| "still_frame" \| "voiceover" \| "dialogue" }` |
| `POST` | `/v1/proactive/scan` | 否 | 预算守卫下扫描到期承诺与观察信号生成主动草稿 |
| `GET` | `/v1/proactive/drafts` | 否 | 获取待处理主动推进草稿（锁屏自动脱敏） |
| `POST` | `/v1/proactive/drafts/:draftRef/decide` | 否 | 接受或忽略主动草稿 `{ "decision": "accept" \| "dismiss" }` |
| `POST` | `/v1/office/egress-preflight` | 否 | 敏感财务/隐私/密钥外发预检，返回脱敏文本与审批等级 |
| `POST` | `/v1/playbooks/skillify` | **必填** `Idempotency-Key` | 将成功 Run/剧组会话提炼为声明式 SOP、PromptApp 与口味规则 |

### 3. 自适应 Pane、受控动态网页与四维 HUD
| 方法 | 路径 | 幂等键 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/v1/threads/:kind/:ref/pane-deck?space_ref=` | 否 | 获取会话推荐面板、挂载载荷与 `ambient_hud`（`:kind` 为 `bot` 或 `team`） |
| `GET` | `/v1/panes/hud?space_ref=` | 否 | 单独读取常驻四维遥测 HUD |
| `GET` | `/v1/panes/webapps?thread_key=` | 否 | 列出托管动态网页沙箱站点 |
| `POST` | `/v1/panes/webapps` | **必填** `Idempotency-Key` | 编译净化并发布动态网页（剥离外链脚本与凭据，超配额返 `402 quota_exceeded`） |
| `GET` | `/v1/panes/webapps/:siteRef` | 否 | 读取动态网页编译包与 `post_message_envelope` |
| `POST` | `/v1/panes/webapps/:siteRef/feed` | 否 | 更新动态网页只读 `data_feed` 数据源 |
| `DELETE` | `/v1/panes/webapps/:siteRef` | 否 | 归档动态网页并释放活跃站点配额 |

### 4. 商业权益、积分账本与预估报价（`/v1/commerce/*`）
| 方法 | 路径 | 幂等键 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/v1/commerce/entitlement` | 否 | 读取 `self_hosted_byok` / `managed_cloud` 档位、配额与三池余额 |
| `PATCH` | `/v1/commerce/entitlement` | 否 | 切换计费模式、云端档位或充值模拟对账（锁屏返 `423`） |
| `POST` | `/v1/commerce/quote` | 否 | 计算 `fast` / `off_peak`（半价）积分消耗与扣减顺序预览 |
| `POST` | `/v1/commerce/packs/verify` | 否 | 校验 `pro_verified` 剧组模板包 SHA-256 摘要与零代码许可 |

### 5. 新增 SSE 事件（`/v1/ui/events`）
- `media.job.updated`：`{ job_ref, kind, route, status, reconcile_required, artifact_refs?, candidates?, redacted_preview? }`
- `pane.deck.updated`：`{ thread_key, recommended_pane, redacted_preview? }`

---

## 三、可直接复用的前端 TypeScript 类型草案

```ts
export type BillingMode = 'self_hosted_byok' | 'managed_cloud'
export type CloudTier = 'free' | 'plus' | 'pro' | 'studio'
export type ExecutionLane = 'fast' | 'off_peak'
export type AdaptivePaneKind =
  | 'bot_profile_compact'
  | 'storyboard_cast'
  | 'script_outline_diff'
  | 'live_webapp_sandbox'

export interface CommerceEntitlement {
  schema: 'assistant.commerce_entitlement.v1'
  owner_ref: string
  billing_mode: BillingMode
  tier: CloudTier
  ledger_state: 'ready' | 'unknown'
  quotas: {
    concurrent_runs: number | null
    hosted_sites: number | null
    cloud_watchers: number | null
    max_video_resolution: '720p' | '1080p'
    max_video_duration_s: 5 | 10 | 15
    pro_packs: boolean
  }
  credits: {
    /** null 表示未知或 BYOK 无平台积分上限，前端严禁当作 0 */
    available_total: number | null
    daily_refresh_balance: number | null
    monthly_fast_balance: number | null
    topup_balance: number | null
    settled_spend_usd: number | null
    off_peak_discount_pct: 50
  }
  verified_pack_ids: string[]
  revision: number
  updated_at: string
}

export interface CommerceQuote {
  schema: 'assistant.commerce_quote.v1'
  billing_mode: BillingMode
  tier: CloudTier
  operation: 'image_single' | 'image_compare_3' | 'video_t2v' | 'video_i2v' | 'drama_crew_batch' | 'hosted_webapp'
  lane: ExecutionLane
  fast_credits: number
  off_peak_credits: number
  effective_credits: number
  available_credits: number | null
  tier_allowed: boolean
  tier_block_reason?: string
  budget_guard_action: 'allow' | 'require_confirm' | 'reconcile_required' | 'upgrade_or_byok'
  deduction_plan: {
    from_daily_refresh: number
    from_monthly_fast: number
    from_topup: number
  } | null
}

export interface MediaCandidate {
  candidate_id: string
  index: number
  artifact_ref?: string
  external_uri?: string
  adopted: boolean
}

export interface MediaJob {
  schema: 'assistant.media_job.v1'
  job_ref: string
  kind: 'image' | 'video_t2v' | 'video_i2v'
  route: 'eikona' | 'aigora_gateway' | 'scaena_shot'
  mode: 'single' | 'compare_3'
  lane: ExecutionLane
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'
  reconcile_required: boolean
  model_ref: string
  prompt: string
  redacted_preview?: string
  size: string
  aspect_ratio: '1:1' | '16:9' | '9:16'
  quality: 'low' | 'medium' | 'high' | 'auto'
  duration_s?: 5 | 10 | 15
  resolution?: '720p' | '1080p'
  reference_uris: string[]
  scaena_binding?: {
    project_ref: string
    episode_ref: string
    shot_ref: string
    character_anchor_refs: string[]
    sonora_audio_ref?: string
    scaena_operation_ref: string
    solocut_bundle_ref: string
  }
  candidates: MediaCandidate[]
  artifact_refs: string[]
  credits_charged: number
  receipt_ref: string
  created_at: string
  updated_at: string
}

export interface CharacterAnchorSlot {
  anchor_id: string
  name: string
  role: 'lead' | 'supporting' | 'location'
  reference_uri?: string
  frozen: boolean
  frozen_at?: string
}

export interface DramaShotSlot {
  shot_id: string
  order: number
  beat_title: string
  dialogue: string
  camera_note: string
  character_anchor_ids: string[]
  still_artifact_ref?: string
  video_artifact_ref?: string
  audio_artifact_ref?: string
  media_job_ref?: string
  status: 'draft' | 'still_ready' | 'video_ready'
  revision: number
  slot_revisions: Record<'still_frame' | 'video_clip' | 'voiceover' | 'dialogue', number>
}

export interface AmbientHudTelemetry {
  grounding: {
    active_memory_count: number
    temporal_fact_count: number
    contested_fact_count: number
    pinax_linked: boolean
  }
  budget_and_credits: {
    billing_mode: BillingMode
    tier: CloudTier
    available_credits: number | null
    space_remaining_units: number | null
    settled_spend_usd: number | null
  }
  agent_team_pulse: {
    active_runs: number
    max_depth_active: number
    waiting_approvals: number
    unknown_reconcile_runs: number
    auto_turn_cap: 4
  }
  ecosystem_readiness: Record<
    'eikona' | 'aigora_video' | 'scaena' | 'sonora' | 'auctra' | 'pinax' | 'drivebridge',
    'ready' | 'configured_gateway' | 'optional_cli_missing'
  >
}

export interface ThreadPaneDeck {
  schema: 'assistant.pane_deck.v1'
  thread: { kind: 'bot' | 'team'; ref: string; key: string }
  recommended_pane: AdaptivePaneKind
  available_panes: readonly AdaptivePaneKind[]
  mounted_pane: Record<string, unknown>
  ambient_hud: AmbientHudTelemetry
  locked: boolean
}
```
