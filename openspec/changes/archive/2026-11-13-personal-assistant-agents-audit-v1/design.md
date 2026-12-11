# 设计：assistant.agents_audit.v1

## 能力

```json
{ "features": { "run_attribution": true, "proposals": true, "audit_log": true, "todo_tags": true } }
```

客户端只认 `=== true`。四项可以分别上线；某一项没实现时不声明即可。

## 1. Run 归属（快照 `runs[]` 与 `GET /v1/runs*`）

| 字段 | 说明 |
| --- | --- |
| `bot_ref?` | 执行这个 Run 的 Bot；编队 lead 填 lead Bot |
| `runtime_ref?` | 运行时注册表引用，例如 `rt_codex` |
| `runtime_kind?` | `hermes \| herdr_core \| codex \| claude_code \| fake`；其他值客户端显示为 unsupported |
| `template_name?` | 子代理模板名，例如 `implementer` |
| `spawned_by` | 既有字段；`todo_dispatch` 是合法值 |
| `dispatched_by?` | `{ "kind": "user" \| "bot" \| "team" \| "schedule" \| "todo", "ref"?: string }` |

`dispatched_by` 按生成路径如实记录，不在读取时推断：

- 待办派发（todos 派发 → `spawned_by: todo_dispatch`）：`{kind:'todo', ref: todo_ref}`；
- 编队派发：`{kind:'team', ref: team_ref}`；
- 由父 Run 生成的子代理（`spawnSubagent`、team playbook 的子任务）：
  - 父 Run 有 Bot 时为 `{kind:'bot', ref: 父 Run 的 bot_ref}`；
  - 否则为 `{kind:'team', ref: 父 Run 的 team_ref}`；
- 由 UI 或 quick intent 直接发起：`{kind:'user'}`。不写 owner_ref，避免泄露身份；
- 定时任务：`{kind:'schedule', ref?: schedule_ref}`；
- 历史数据或无法确定：省略字段。

示例：

```json
{ "ref": "run_sub_research_06", "role": "subagent", "status": "running", "parent_run_ref": "run_team_lead_04",
  "team_ref": "team_research_cell", "bot_ref": "bot_research_lead", "runtime_ref": "rt_claude_code",
  "runtime_kind": "claude_code", "template_name": "researcher", "spawned_by": "control_plane",
  "dispatched_by": { "kind": "bot", "ref": "bot_research_lead" } }
```

### Herdr 窗格归属（快照 `herdr_panes[]`）

窗格投影 `projectPane` 增加两个可选字段 `terminal_id?`（等于内部 `pane.terminal_id`）和 `run_ref?`（控制面已知的所属 Run，即 `run.herdr_terminal_id === pane.terminal_id` 的那一个）。客户端优先按 `run_ref` 挂窗格，其次按 `terminal_id`；会话里不再单独列出窗格，没有归属的窗格只出现在「系统 → 运行时」。

## 2. 决策项 `assistant.proposal.v1`

```json
{ "schema": "assistant.proposal.v1", "proposal_ref": "prop_sync_strategy_01",
  "title": "评审纪要同步：增量还是全量重建？", "summary": "……",
  "proposer": { "kind": "bot", "ref": "bot_research_lead" },
  "run_ref": "run_team_lead_04", "bot_ref": "bot_research_lead", "team_ref": "team_research_cell",
  "options": [
    { "option_id": "incremental", "label": "增量同步", "detail": "……", "risk_tier": "medium", "recommended": true,
      "impact": { "files": ["src/sync/pinax.ts"], "external_writes": [], "summary": "改 2 个文件" } },
    { "option_id": "rebuild", "label": "每次全量重建", "risk_tier": "low",
      "impact": { "files": ["src/sync/pinax.ts"], "external_writes": [] } } ],
  "status": "pending", "expires_at": "2026-11-09T12:00:00Z", "revision": 1,
  "created_at": "2026-11-09T01:40:00Z", "updated_at": "2026-11-09T01:40:00Z" }
```

已决策的项带 `"decision": { "kind": "accept|reject|request_revision", "option_id"?, "reason"?, "decided_by": "<owner 显示名或 user>", "decided_at": "..." }`。

字段约束：
- `title` ≤120；`summary` ≤2000；
- `options` 1–6 个，`option_id` 在项内唯一，`label` ≤80，`detail` ≤600；
- `risk_tier` 取 `low|medium|high`；
- `impact.files` ≤40 条，必须是仓库内相对路径，不能是绝对路径或家目录路径；`impact.external_writes` ≤10 条，是人能读懂的摘要；
- `proposer.kind` 取 `bot|agent|system`，`agent` 时 ref 是 run_ref。

状态：
- `pending → accepted | rejected | revision_requested`；
- 过了 `expires_at` 的 pending 在读取时转为 `expired`，并发出 `proposal.expired`；
- 控制面无法确认某次决策是否生效时，线上值写 `reconcile_required`，客户端规范化为 `unknown`。

### 创建

内部方法 `control.createProposal(owner, input)`，供 Bot 或 Agent 运行时调用。同时提供 MCP/CLI 工具 `proposal.create`（参数与上面的实体一致，去掉 status、decision、revision）。必须发出 `proposal.created` 事件；如果该 Run 属于编队，还要 `postChatEvent` 到编队线程，提示「有一个方案等你决定」。

fake 模式需要种子数据，便于客户端联调，内容同客户端 mock 场景 `agent_team_ops`：
- 2 条 pending（其中 1 条有外部写入、`risk_tier` high）；
- 1 条 `reconcile_required`；
- 1 条 accepted。

### 路由

- `GET /v1/proposals?status=pending` → `{ "proposals": [ProposalItem...] }`，按 `updated_at` 倒序，只返回本 owner 的。
- `POST /v1/proposals/:ref/decision`
  - 请求头：`Idempotency-Key`（必填），`If-Match: <revision>`（必填）。
  - 请求体：`{ "kind": "accept", "option_id": "incremental" }`，或 `{ "kind": "reject", "reason": "……" }`，或 `{ "kind": "request_revision", "reason": "……" }`。
  - 成功返回 200：`{ "proposal": ProposalItem, "replayed": false }`。
  - 相同 key、相同载荷：返回 200 和原结果，`replayed: true`。
  - 采纳后发出 `proposal.decided`。如果有 `run_ref`，把决策结果以 steer 文本的形式注入该 Run，例如「用户采纳了方案：增量同步」；Run 状态不变，不推导完成。
  - 驳回或要求修改：同样注入 steer 文本，带上理由。

错误一律用控制面既有错误结构 `{ error: { code, message, retryable, recovery, correlation_id } }`，或沿用 `ControlPlaneApiError`：

| 情况 | HTTP | code |
| --- | --- | --- |
| 能力未开 | 404 | `capability_missing` |
| 不存在或跨 owner | 404 | `not_found` |
| 状态是 reconcile_required | 409 | `reconcile_required`（recovery `reconcile`） |
| 不是 pending | 409 | `invalid_transition` |
| revision 不符 | 409 | `revision_conflict` |
| 同 key 不同载荷 | 409 | `idempotency_conflict` |
| 缺 key、kind 非法、option 非法、驳回无理由、理由超过 1000 字 | 400 | `invalid_argument` |
| 写入被锁（kill-switch） | 503 | `writer_unavailable` |

### Run 审批进快照

- 快照 `approvals[]`：本 owner 状态为 `pending` 的 `Approval`，原样投影（`ref` 同时输出为 `approval_ref`）。
- `POST /v1/approvals/:ref` 保持兼容：继续接受 `{decision: 'approved'|'denied', feedback?}`，新增支持 `Idempotency-Key` 重放；拒绝时 `feedback` 可以为空（兼容旧行为）。客户端 UI 会要求填写理由。
- 快照 `proposals[]`：未决的（pending 和 reconcile_required），加上最近 20 条已决的。

## 3. 审计 `assistant.audit_entry.v1`

审计条目是 `store.events` 的投影，每个领域事件对应一条，`seq = Number(event.cursor)`：

```json
{ "schema": "assistant.audit_entry.v1", "entry_ref": "aud_00042", "seq": 42, "occurred_at": "...",
  "actor": { "kind": "user|bot|agent|system", "ref": "bot_research_lead", "label": "研究小组 Lead" },
  "event_type": "proposal.decided", "aggregate_kind": "proposal", "aggregate_ref": "prop_sync_strategy_01",
  "summary": "采纳「增量同步」：评审纪要同步……", "outcome": "ok|denied|failed|unknown",
  "detail": { "decision": "accept", "option_id": "incremental" }, "correlation_id": "corr_..." }
```

字段规则：
- **actor**：用户触发的写入记为 `user`，不带 ref 也可以；Bot 回复或调度记为 `bot`；Run 内部动作记为 `agent`，ref 是 run_ref；调度器、超时、对账记为 `system`。
- **aggregate_kind**：取事件 `aggregate_ref` 的前缀映射，`run_`→run、`prop_`→proposal、`todo_`→todo、`bot_`→bot、`team_`→team、`approval_`→approval、`cn_`→connector、`ai_`→action_intent；其他归为 `other`。
- **summary**：一句中文摘要，≤300 字，不含正文。
- **detail**：只放白名单键，例如 status、decision、option_id、reason、bot_ref、run_ref、parent_run_ref、runtime_kind、approval_ref、count 类数值。凡键名匹配 `token|secret|password|authorization|cookie|body|content|prompt` 的值，一律写成 `"[redacted]"`。设备锁定时，`reason` 也写成 `[redacted]`。
- **outcome**：被拒类事件（`*.denied`、`permission_denied`）记 `denied`；失败类记 `failed`；`reconcile_required` 记 `unknown`；其他记 `ok`。

`GET /v1/audit` 的查询参数：
- `cursor`：只返回 seq 小于它的；
- `actor`：`user|bot|agent|system`；
- `actor_ref`；
- `aggregate`：aggregate_kind；
- `type`：精确匹配，或者前缀匹配，例如 `proposal` 匹配 `proposal.*`；
- `since` 和 `until`：ISO 时间，闭区间；
- `limit`：1–200，默认 50。

返回 `{ "entries": [...], "next_cursor"?: "41" }`，按 seq 倒序；只包含 `eventsSince` 同等 owner 过滤后的事件。参数非法时返回 400 `invalid_argument`。

## 4. 待办标签

- `TodoItem.tags: string[]`：始终输出，没有就是 `[]`。
- 创建（POST）和 PATCH 时接受 `tags?: string[]`：
  - 先去掉首尾空白和开头的 `#`；
  - 去重时大小写不敏感，保留首次出现的写法；
  - 以下情况返回 400 `invalid_argument`：超过 8 个；单个超过 24 字符（按 Unicode 码点计）；含空白或逗号；处理后为空。
  - PATCH 的 tags 是整体替换，并参与 revision 和幂等摘要。
- `GET /v1/todos?tag=研究`：大小写不敏感的精确匹配。
- 种子待办补上标签，与客户端 mock 一致：
  - weekly_brief：`周报`、`运维`
  - review_notes：`评审`、`Pinax`
  - calendar：`日程`
  - expense：`报销`
  - note：`基地`

## 不在本合同内

- 客户端审计页的 CSV 导出在浏览器本地生成。
- 待办分组和快速添加解析由客户端完成。
- 基地 2.5D 布局只存客户端本机偏好。
