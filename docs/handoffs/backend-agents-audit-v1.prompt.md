status: draft
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# 后端对接提示词：assistant.agents_audit.v1

> 整段复制给 `agent/personal-assistant` 的后端 agent。合同的权威版本在后端本地 change `openspec/changes/personal-assistant-agents-audit-v1/design.md`；本文是开工摘要，两者冲突时以 design.md 为准。

---

你在 `agent/personal-assistant` 子项目里工作（Bun + TypeScript 控制面）。先读本目录的 `AGENTS.md`，再读 `openspec/changes/personal-assistant-agents-audit-v1/`（proposal、design、tasks、specs），按 tasks.md 的 1.1 到 1.5 逐项实现，完成一项勾一项。

## 背景

客户端 `client/personal-assistant` v7 已经按这份合同写好了合同解析、mock 和 UI，未声明的能力会 fail-closed：
- 会话页只显示 Bot、群聊和 Agent；Agent 行要显示「由谁调度」；
- 新增审计与决策页 `#/audit`：待决策、决策记录、审计日志；
- 待办带标签。

客户端解析代码可作参照：
- `client/personal-assistant/packages/contracts/src/agents-audit.ts`
- `client/personal-assistant/packages/contracts/src/index.ts`：`ProductRunItem`、`UiSnapshot.proposals` / `approvals`、`features.*`
- 客户端 mock 的行为基准：`client/personal-assistant/packages/api-mocks/src/audit-mock.ts`。种子数据和错误顺序请与它保持一致，这样联调时页面表现相同。

## 要改的文件（参考位置）

- `src/core.ts`
  - `Run` 类型补 `dispatched_by`，生成路径在待办派发、编队派发、子代理生成、control_plane 和 quick intent 处，搜索 `spawned_by:`。
  - 新增 `Proposal` 类型、`store.proposals`，以及 `createProposal`、`decideProposal`、`listProposals`、`auditPage`。
  - `snapshot(owner)` 增加 `proposals[]`、`approvals[]`，runs 投影补字段。
  - capabilities（搜索 `approvals: true` 附近的 features 块）声明 4 个新键。
  - HTTP 路由加在 `/v1/approvals` 匹配附近。
- `src/persistence.ts`：持久化 `proposals`。
- `src/todo-types.ts`、`src/todos.ts`：tags 字段、校验、`list(owner, {tag})`；`/v1/todos` 的 GET 读 `tag` 参数。
- `src/todo-seed.ts`：种子标签。
- `src/triage.ts`：pending 的决策项进 `needs_you`，原因 `approval_pending`，目标是它的 run（如果有 run）。
- `src/mcp.ts`、`src/cli.ts`：`proposal.create`、`proposal.list`、`proposal.decide` 工具。
- 新测试 `tests/agents-audit.test.ts`；在 `tests/todos.test.ts` 补标签用例。

## 接口摘要

### capabilities

```json
{ "features": { "run_attribution": true, "proposals": true, "audit_log": true, "todo_tags": true } }
```

### 快照中的 Run（新增字段）

```json
{ "bot_ref": "bot_research_lead", "runtime_ref": "rt_claude_code", "runtime_kind": "claude_code",
  "template_name": "researcher", "dispatched_by": { "kind": "bot", "ref": "bot_research_lead" } }
```

`runtime_kind` 取值 `hermes|herdr_core|codex|claude_code|fake`；`dispatched_by.kind` 取值 `user|bot|team|schedule|todo`。来源不确定时省略字段，不要猜。

### 快照中的 Herdr 窗格（新增字段）

```json
{ "pane_ref": "pane_hc_term_01", "terminal_id": "term_01", "run_ref": "run_sub_research_06", "...": "..." }
```

在 `projectPane` 里输出 `terminal_id` 和 `run_ref`（`run.herdr_terminal_id === pane.terminal_id` 的那个 Run，找不到就省略）。客户端靠这两个字段把窗格挂到对应的 Agent 上。

### 决策

```http
GET /v1/proposals?status=pending
→ 200 { "proposals": [ { "schema": "assistant.proposal.v1", "proposal_ref": "prop_sync_strategy_01", "title": "...", "summary": "...",
        "proposer": { "kind": "bot", "ref": "bot_research_lead" }, "run_ref": "run_team_lead_04",
        "options": [ { "option_id": "incremental", "label": "增量同步", "risk_tier": "medium", "recommended": true,
                       "impact": { "files": ["src/sync/pinax.ts"], "external_writes": [] } } ],
        "status": "pending", "revision": 1, "expires_at": "...", "created_at": "...", "updated_at": "..." } ] }

POST /v1/proposals/prop_sync_strategy_01/decision
Idempotency-Key: <uuid>
If-Match: 1
{ "kind": "accept", "option_id": "incremental" }      // 或 {"kind":"reject","reason":"..."} / {"kind":"request_revision","reason":"..."}
→ 200 { "proposal": { ...,"status": "accepted", "revision": 2,
        "decision": { "kind": "accept", "option_id": "incremental", "decided_by": "...", "decided_at": "..." } }, "replayed": false }
```

按以下顺序检查，与 mock 一致：

1. 能力开关；
2. 幂等（同 key 不同载荷 → `idempotency_conflict`；同载荷 → 重放，`replayed: true`）；
3. 是否存在（不存在或跨 owner → 404 `not_found`）；
4. 状态 `reconcile_required` → 409 `reconcile_required`；
5. 不是 pending → 409 `invalid_transition`；
6. revision 不符 → 409 `revision_conflict`；
7. 参数（option 非法、驳回或要求修改没有理由、理由超过 1000 字）→ 400 `invalid_argument`；
8. 写入被锁 → 503 `writer_unavailable`。

错误统一抛 `ControlPlaneApiError(status, code, message, retryable=false, recovery)`。

决策成功后：
- 发出 `proposal.decided` 事件；
- 如果有 `run_ref`，用 steer 把结论注入该 Run（采纳哪个方案，或驳回、修改的理由）；
- **Run 和 Goal 的状态不变**。

Run 审批（已有路由）：`POST /v1/approvals/:ref`，请求体 `{ "decision": "approved"|"denied", "feedback"?: "..." }`。客户端会带 `Idempotency-Key`，请支持重放；返回体保持现状，即 Approval 对象，客户端同时兼容 `{approval: ...}`。快照 `approvals[]` 投影本 owner 的 pending 审批，每条带 `approval_ref`，值等于 `ref`。

### 审计

```http
GET /v1/audit?actor=user&aggregate=proposal&type=proposal&since=2026-11-09T00:00:00Z&limit=50&cursor=120
→ 200 { "entries": [ { "schema": "assistant.audit_entry.v1", "entry_ref": "aud_00119", "seq": 119, "occurred_at": "...",
        "actor": { "kind": "user", "label": "你" }, "event_type": "proposal.decided",
        "aggregate_kind": "proposal", "aggregate_ref": "prop_sync_strategy_01",
        "summary": "采纳「增量同步」：评审纪要同步……", "outcome": "ok",
        "detail": { "decision": "accept", "option_id": "incremental" } } ],
      "next_cursor": "70" }
```

- 由 `store.events` 投影，`seq` 取 `Number(cursor)`，按 seq 倒序；
- `cursor` 只返回 seq 更小的；`type` 支持前缀匹配；`limit` 取 1–200，默认 50；
- owner 过滤与 `eventsSince` 一致；
- `detail` 只放白名单键，敏感键写成 `"[redacted]"`，规则见 design.md §3。

### 待办标签

```http
POST /v1/todos   { "title": "写周报", "tags": ["#研究", "周报"] }  → todo.tags = ["研究","周报"]
GET  /v1/todos?tag=研究
```

规则：
- 去掉首尾空白和开头的 `#`；
- 去重时大小写不敏感，保留首次写法；
- 最多 8 个，每个 1–24 字符，不能含空白或逗号，否则返回 400 `invalid_argument`；
- PATCH 时整体替换；
- 没有标签时始终输出 `[]`。

## fake 种子（联调用，与客户端 mock 场景 `agent_team_ops` 对齐）

- 决策项：
  - `prop_sync_strategy_01`：pending，2 个选项，推荐 incremental；
  - `prop_notify_team_02`：pending，send 选项为 high 风险，有 1 条 external_write；
  - `prop_cache_unknown_03`：`reconcile_required`，revision 2；
  - `prop_branch_name_04`：accepted。
- Run 审批：给某个子代理 Run 生成 1 条 pending。
- 种子 Run 的运行时：lead 用 hermes，子代理用 codex 或 claude_code。

## 验收

- `bun run check` 全绿（typecheck 和 bun test）。
- 新测试至少包括：
  - `run attribution: subagent dispatched_by parent bot`
  - `run attribution: todo dispatch`
  - `proposals: accept / reject requires reason / request_revision`
  - `proposals: revision_conflict, invalid_transition, reconcile_required`
  - `proposals: idempotent replay and idempotency_conflict`
  - `proposals: accept does not change run or goal status`
  - `proposals: cross-owner 404`
  - `audit: filters, type prefix, cursor pagination, redaction, owner isolation`
  - `todos: tags clean / too many / filter`
- 用 `X-User-Ref: user_demo` 调 `GET /v1/capabilities`，能看到 4 个新键为 true。
- 完成后在 tasks.md 勾选，并写下验证命令和结果。

## 禁止事项

- 严禁在任何阶段运行 race 检测。
- 不 `git push`，不建远程仓库，不注册 submodule，不部署。
- 不做真实外部写入：决策项里的 `external_writes` 只是描述，执行仍然走既有的 ActionIntent 审批链路，不能直接发飞书等消息。
- 不把 Bot queued、Herdr working 或单个 Run 的终态推导成 Goal 已完成；决策也不推导完成。
- `unknown` / `reconcile_required` 不提供重试语义，只能对账。
- 测试只用内存 Store 和临时目录，不连真实 Hermes、Herdr 或外部服务。
- 文档和代码注释里不写内网 IP、主机名、家目录路径。
- 不修改 `client/personal-assistant` 的代码。发现合同问题时，记录在 tasks.md 末尾的「合同问题」小节，由客户端会话处理。
