status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Personal Assistant V3 智核跨端联调验收清单 (`INTEGRATION_VERIFIED`)

状态：**前后端契约、控制面真模型桥接、SSE 实时推送、离线红蓝对抗基准（Eval 15/15）及 Web/Mobile V3 视图已全链路打通并过门禁。**

## 1. 能力探测

- 端点：`GET /v1/capabilities`
- 判定字段：
  - `features.social_workos_v2 === true`
  - `features.intelligence_v3 === true`
  - `features.browser_copilot_v1 === true`
  - `features.federation_bridge_v1 === true`

## 2. 时序防污染记忆图谱与 ContextPack (`assistant.memory_graph.v2`)

| 方法与路径 | 用途 | 关键响应字段 / 状态码 | 锁屏行为 (`locked=true`) |
| :--- | :--- | :--- | :--- |
| `GET /v1/social/spaces/:ref/memory/facts?status=&topic=` | 查询空间时序事实链 | `facts[]`: `{ fact_ref, topic, status: 'active' \| 'superseded' \| 'contested', text, valid_from, valid_until?, superseded_by? }` | `200`，每条 `text: ""` 并附 `redacted_preview` |
| `POST /v1/social/spaces/:ref/memory/facts` | 写入新事实（默认替代同主题旧事实；`mode: "contest"` 进入冲突池） | `201`，返回 `{ fact, active, contested }` | `423 device_locked` |
| `POST /v1/social/spaces/:ref/memory/facts/:factRef/resolve` | 人工裁决冲突事实（`{ decision: "keep" \| "discard" }`） | `200`，返回 `{ resolved, active, contested }` | `423 device_locked` |
| `GET /v1/social/spaces/:ref/context-pack?max_bytes=2048` | 导出跨 Harness 安全上下文包（严格 `<= 2048` 字节） | `200`，`{ schema: "assistant.context_pack.v1", byte_length, active_facts, taste_rules, chemistry_notes, serialized_prompt }` | `423 device_locked` |

- **前端渲染约束**：
  - 默认列表仅展开 `status === "active"`；`superseded` 事实折叠在历史时间轴；
  - `contested` 事实高亮展示并提供“采纳（keep）/ 废弃（discard）”双按钮；
  - 空间快照 `GET /v1/social/spaces/:ref` 已增量附带 `intelligence_v3: { active_fact_count, contested_fact_count, chemistry }`，向后兼容现有 `@pa/contracts` 解析器。

## 3. 独立质检官盖章闭环 (`assistant.verifier_loop.v1`)

| 方法与路径 | 用途 | 关键规则与状态码 |
| :--- | :--- | :--- |
| `POST /v1/missions/:ref/verify` | 对 Mission 执行异体 Bot 四项质检并持久化盖章 | 请求 `{ author_ref, reviewer_ref, group_ref?, checks: { citation, budget, consistency, taste }, notes? }`；自审返回 `400 self_review_forbidden` |
| `POST /v1/missions/:ref/complete` | 完成 Mission | 若创建时声明 `require_verifier: true`，未获 `verdict === "verified"` 盖章前返回 `409 verifier_stamp_required` |
| `GET /v1/social/verifications?space_ref=` | 查询空间持久化质检回执 | 返回 `receipts[]`，锁屏时隐藏 `notes` |

- **零新组件复用群组裁决卡**：
  - 当关联 `group_ref` 的质检第 1 轮未通过时，后端自动在群组追加 `status_note` 返工清单；
  - 第 2 轮仍未通过（`needs_human`）时，后端自动将群组置为 `suspended_for_ruling`，并发出标准 `decision_matrix` 卡片（`reason: "disagreement"`, `options: ["continue", "summarize_stop", "stop"]`），前端现有群组裁决面板可直接点击并调用 `POST /v1/social/groups/:ref/rulings` 恢复。

## 4. 受控事件值班触发器 (`assistant.event_watcher.v1`)

| 方法与路径 | 用途 | 安全守卫与返回码 |
| :--- | :--- | :--- |
| `POST /v1/social/watchers` | 投递外部唤醒事件（`mail` / `calendar` / `hotlist` / `drivebridge` / `webhook`） | 强制 `autonomy_ceiling <= 1`；支持 `X-PA-Signature` 常量时间 `HMAC-SHA256`（错签 `401`）；Drizzle 持久化幂等重放返回 `200 replayed`；`>= 60s` 冷却期内返回 `400 cooldown`（含 `retry_after_seconds`） |
| `GET /v1/social/watchers?space_ref=` | 查询值班唤醒账本与草稿引用 | 每条成功唤醒自动写入空间 `watcher_inbox` 待审草稿（带 `[untrusted_event:<source>]` 防注入隔离前缀），绝不在后台自动外发 |

## 5. 浏览器人机共驾与示范学技能 (`assistant.browser_copilot.v1`)

| 方法与路径 | 用途 | 安全守卫与返回码 |
| :--- | :--- | :--- |
| `POST /v1/social/browser/takeover` | 遇验证码/登录墙/二次验证发起人工接管并通知群组 | 拦截本地 `file://`/`chrome://` 与密码库域名（`400`）；`ChromeRelayHub` 挂起期间拒绝自动动作（`409 human_takeover_active`） |
| `POST /v1/social/browser/takeover/:ref/resume` | 人工在本地浏览器完成后交还控制权 | 绝不采集或回传人工输入的密码/Cookie/验证码 |
| `POST /v1/social/browser/playbooks/synthesize` | 从脱敏操作轨迹合成声明式浏览器技能 | `executable_code: false`；`type` 动作自动参数化为 `{{input_N}}`；保留提交/支付点击的 `tier: 2` 确认门；携带 `script`/`eval` 直接拒绝（`400`） |
| `GET /v1/social/browser/playbooks?space_ref=` | 查询空间浏览器接管记录与声明式技能 | 锁屏时标题与备注自动脱敏 |

## 6. 群组受控镜像与客座 Agent 通行证 (`assistant.federation_bridge.v1`)

| 方法与路径 | 用途 | 安全守卫与返回码 |
| :--- | :--- | :--- |
| `POST /v1/social/mirrors` | 绑定空间群组与外部通知话题（`feishu_topic` 等） | 只存不透明 `external_thread_ref`，严禁存入任何凭据/Bot Token |
| `POST /v1/social/mirrors/:ref/digest` | 导出隐私脱敏的群组摘要与待拍板 `payload_digest` | `personal_memory_included: false`，绝不导出 `personal` 或 `bot_private` 记忆；锁屏返回 `423` |
| `POST /v1/social/mirrors/:ref/ruling` | 回传外部话题拍板结果（`continue` \| `summarize_stop` \| `stop`） | 校验 `payload_digest`（不匹配返回 `409 approval_digest_mismatch`）与 `idempotency_key` 幂等重放 |
| `POST /v1/social/guest-passes` | 签发短期受限客座通行证（单群组、限轮次、`autonomy_ceiling <= 1`） | `pass_token` 仅在签发响应返回一次，数据库仅持久化 `token_sha256`；请求 `autonomy_ceiling > 1` 返回 `400` |
| `POST /v1/social/guest-passes/:ref/turn` | 外部客座 Agent 持 `X-Guest-Token` 发言 | 常量时间校验 SHA-256（错签 `401`）；防注入清洗后以 `[guest:<label>]` 入群；超额返回 `409 pass_exhausted` |
| `POST /v1/social/guest-passes/:ref/revoke` | 一键吊销客座通行证 | 立即置为 `revoked`，后续调用返回 `409 pass_revoked` |
