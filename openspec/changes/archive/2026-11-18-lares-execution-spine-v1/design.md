# Design：Lares 执行脊柱 v1

> 范围：五个机制的接口契约，以及它们和 `AGENTS.md` 不变量 1–5 怎么接上。
> 命名一律沿用既有概念，新出现的只有 5 个 schema id，都挂在已有实体下面。
> 现状代码参照（只读）：
> - `src/runtime/registry.ts`（`RuntimeDriver`）
> - `src/runtime/{acp,codex,stdio-rpc,herdr-core,worktree}.ts`
> - `src/plugins/credential-proxy.ts`（`CredentialRefProxy`）
> - `src/usage/index.ts`（`UsageEntry`、`UsageCostState`）
> - `src/stats/rollup.ts`
> - `src/core.ts`（`budget_reserved`）

## 0. 总图

```
             ┌──────────────── Lares 控制面（唯一 canonical state）────────────────┐
  brief.v1 ─▶│ Approval ─▶ ProductRun ─▶ WorktreeLease ─▶ Checkpoint ─▶ ExecutionReceipt │
             │      ▲            │  ▲                                     │            │
             │      │ 冒泡        │  │ run_event.v1（Event Spine，Observation 子类型）  │
             │      │            ▼  │                                     ▼            │
             │  RuntimeDriver 适配层（pa-native / Codex / Claude / Hermes / ACP）     │
             │            │ 只拿 token+base_url          ▲ usage 回写                    │
             │            ▼                              │                              │
             │  模型凭证网关（127.0.0.1:随机端口）── 注入真实 key ──▶ Aigora/provider      │
             └──────────────────────────────────────────────────────────────────────┘
                     │ 只读投影
                     ▼
        「工作」Run 回放 / 本地用量看板（零外传）
```

## 1. Event Spine（执行事件脊柱）

**对应缺口**：redesign §二 的「第一缺口」和「核心价值没被每天验证」。不能证明 Bot 干了什么，就没法做 L2 的 7 天验收。

### 1.1 模型

`assistant.run_event.v1` 不是第二套事件系统，它是 `Observation` 的 `kind = 'run_event'` 子类型。它写进现有的 owner-scoped event sequence，由 `/v1/runs/{ref}/events`（`agent-teams` 已规定包含子 Run）和 `/v1/ui/events` 投影出去。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema` | `'assistant.run_event.v1'` | |
| `event_ref` | string | `evt_` + 去重键前 16 位 hex |
| `run_id` | string | 即 `run_ref` |
| `parent_run_id` | string? | 即 `parent_run_ref`；深度 ≤ 2 |
| `actor` | `{kind:'bot'\|'user'\|'runtime'\|'schedule', ref}` | 与 `agents-audit` 的 `dispatched_by` 同形；未知时省略，不猜 |
| `kind` | enum | `session.started` `turn.started` `tool.started` `tool.finished` `file.changed` `command.exec` `approval.requested` `approval.resolved` `usage.reported` `turn.finished` `session.ended` `observability.gap` |
| `tool` | string? | 工具名，≤ 64 字符，例如 `Edit`、`Bash`、`mcp:eikona.render` |
| `target` | string? | 目标摘要：workspace 相对路径或命令首 120 字符（已脱敏）；绝对路径要先改写成 `$WT/…` |
| `cwd` | string? | 改写成 `$WT` 或 `$WT/<rel>`，不出现主机路径 |
| `started_at` / `ended_at` | ISO8601 | `ended_at` 可以为空（进行中） |
| `tokens` | `{input?,output?,cache_read?,cache_write?,reasoning?, state:'actual'\|'estimated'\|'unknown'}` | **复用 `UsageCostState`**；缺数据就是 `unknown`，不能写 0 |
| `status` | `'ok'\|'error'\|'denied'\|'cancelled'\|'unknown'` | 与 `UsageOutcome` 对齐，另加 `denied` 和 `cancelled` |
| `evidence_ref` | string? | 指向 run-artifacts blob（`art_…`）。正文、diff、命令全文、工具参数都放这里 |
| `source` | `'native'\|'hook'\|'transcript'` | 来源层 |
| `source_call_id` | string? | 执行器给的 call/tool_use id |
| `seq` | int | owner 内单调递增，由控制面分配 |

### 1.2 slim()：只存元数据

照搬 CrommaCode `slim()` 的做法，但写进合同。

- **进事件表**：`tool`、`target`（截断加脱敏）、`kind`、时间、tokens、status。
- **进本地 blob**（`evidence_ref`，run-artifacts 安全交付，只在本机）：
  - `content`、`oldString`、`newString`、`patch`、`prompt`、命令全文、工具结果正文。
- **永不保存**：
  - provider raw payload、隐藏系统提示词、完整思维链（`AGENTS.md` 明确排除）；
  - 环境变量值；
  - Authorization 头。
- **脱敏**：沿用 `agents-audit` 的 `[redacted]` 规则。另外，`target` 和 `cwd` 中出现 `sk-`、`ghp_`、`Bearer ` 等模式时整段替换。

### 1.3 来源层与冲突优先级

| 层 | 例子 | 时效 | 可信度 |
| --- | --- | --- | --- |
| L1 native | `rt_pa_native` SDK 事件、Codex app-server `turn/*` `item/*`、Claude `stream-json`、ACP `session/update`、Herdr socket | 实时 | 最高 |
| L2 hook | 执行器 CLI 的 `PreToolUse`/`PostToolUse`/`SessionStart`/`UserPromptSubmit` hook，写本地 `trace.jsonl` 后由控制面拉取 | 近实时 | 中（没有 call id，可能丢） |
| L3 transcript | 执行器自己的 transcript JSONL（会话结束后或周期读取） | 延迟秒级到分钟级 | 只用于 tokens 和缺口回填 |

冲突规则：

1. 同一去重键下，**按层级覆盖：native > hook > transcript**。低层不能覆盖高层已经写的 `status`/`ended_at`，只能补高层缺的字段，比如 tokens 为 `unknown` 时用 transcript 的 `actual` 补上。
2. **tokens 只认一个来源**。一个 turn 的 usage 先认 native；native 没有时用 transcript。**hook 层永不报 tokens**。这条规则用来避开 CrommaCode `bees.usage` 的双计问题（hook 没有 id，加上 transcript 慢刷，会算两次）。
3. Herdr socket 断开时，产生一条 `observability.gap` 事件，并沿用 `herdr.observability_disconnected`，**Run 状态不变**（不变量 2）。断开后由 transcript 回填补齐缺口区间，回填出来的事件带 `source:'transcript'`。

### 1.4 去重键

```
dedupe_key = sha256( run_id | kind | (source_call_id ?? fallback) )
fallback   = tool | target | floor(started_at, 1s) | ordinal_in_second
```

- 数据库唯一约束为 `(owner, dedupe_key)`。重复写入返回已有的 `event_ref`，`replayed:true`。
- `usage.reported` 事件的键是 `run_id | 'usage' | turn_id`，**每个 turn 只有一条**。迟到的高层数据可以升级它（`unknown → actual`），但不会新增一条。
- 回填窗口：Run 进入终态后 15 分钟内允许 transcript 回填；超过窗口还缺 usage，就保持 `unknown`，并在看板上单独列出。

### 1.5 与既有事件的关系

- `herdr.state_changed`、`run.steered`、`run.subagent_spawned`、`run.handoff_created` 保留不变。Event Spine 在投影时为它们生成对应的 `run_event.v1` 视图，**不重写历史事件**。
- CLI `bun run cli -- run events <ref> --events` 与 MCP `pa.execute(run.events)` 同源（不变量 5）。

## 2. 模型凭证网关（Credential Gateway）

**对应缺口**：L2 验收要求「花费不超预算」「零未经批准的外部写入」，redesign §七 也要求「未知花费不显示为 0」。现在 Codex、Claude、Hermes 从各自的 `config.toml`/`settings.json`/`auth.json` 读 key，这部分调用对控制面不可见，预算预留也覆盖不到。

### 2.1 位置

在既有 `CredentialRefProxy` 上扩展出 `ModelGateway`，不新起一个进程，跑在控制面进程内。保留 `approval-hardening` 已规定的能力：

- DNS 解析后 pin 住地址；
- 拒绝私网、CGNAT 和嵌入式 IPv4；
- 重定向逐跳重新校验；
- 跨主机只转发安全头集合。

模型路由沿用 Aigora 路由和 `assistantRoutePolicies`。

### 2.2 签发：`POST /v1/gateway/launch`（控制面内部调用，CLI/MCP 只读可见）

请求：

```json
{ "run_ref": "run_…", "bot_ref": "bot_…", "runtime_kind": "codex", "route_ref": "route_default",
  "wire": "openai-responses" | "anthropic-messages" | "openai-chat", "ttl_s": 900 }
```

响应（`lares.gateway_token.v1`）：

```json
{ "schema": "lares.gateway_token.v1", "token_ref": "gwt_…", "token": "lgw_<32B base64url>",
  "base_url": "http://127.0.0.1:<port>/v1/gateway/<wire>", "expires_at": "…",
  "scope": { "run_ref": "…", "bot_ref": "…", "route_ref": "…", "models": ["…"] },
  "budget": { "reservation_ref": "rsv_…", "reserved_minor": 200, "currency": "CNY" } }
```

- 执行器启动时，只注入 `*_BASE_URL` 和 `*_API_KEY=lgw_…` 这类环境变量（通过适配层的 env allowlist）。**不写任何执行器配置文件**。如果执行器只认配置文件，就为它生成一个 Run 级临时目录（0700），里面的文件 0600，内容只有 base_url 和 `lgw_` token，Run 结束即删除。
- token 只在内存中以 `sha256(token)` 索引，数据库只存 `token_ref`、`scope`、`expires_at`、`revoked_at`。

### 2.3 转发与拒绝码

每个请求按顺序检查，第一个不满足的条件决定拒绝码：

| # | 检查 | HTTP | code | 是否回写 Event Spine |
| --- | --- | --- | --- | --- |
| 1 | 来源 socket 不是 127.0.0.1/::1，或 `Host` 不是 loopback | 403 | `non_loopback_origin` | 只写安全审计 |
| 2 | token 缺失、不匹配，或不是本网关签发 | 401 | `gateway_token_invalid` | 安全审计 |
| 3 | token 过期，或 Run 已终态，或已 revoke | 401 | `token_expired` | 安全审计 |
| 4 | `bot_ref` 未被授权使用该 route/model（Bot 档案的预算/路由维度） | 403 | `bot_not_authorized` | `usage.reported{status:'denied'}` |
| 5 | 熔断开关（kill switch：全局对外写入或模型调用）已拉下 | 503 | `kill_switch_engaged` | `usage.reported{status:'denied'}` |
| 6 | 预算 reserve 失败（Bot 日额度或 Team 额度不足） | 402 | `budget_exhausted` | `usage.reported{status:'denied'}`，并进「今天」：超额暂停询问 |
| 7 | route 未配置，或真实 key 不可用 | 503 | `route_not_configured` | `usage.reported{status:'error'}` |

拒绝响应体沿用 `ControlPlaneApiError` 形状 `{error:{code,message,retryable,recovery}}`。`budget_exhausted` 的 recovery 为 `ask_owner`，其余为 `none`。错误信息里**不包含**任何 key 片段、上游 URL 或上游错误原文。

### 2.4 与预算预留的关系

```
launch ──reserve(run, est)──▶ budget_reserved += est            （social-budget「Reserve before model call」同源）
request ─▶ per-call reserve(delta)  ── 不足 ─▶ 402 budget_exhausted
response ─▶ settle(actual | estimated | unknown)
            · actual/estimated：扣实际值，差额释放
            · unknown（流中断、上游未返回 usage）：保持预留不释放，记为 unknown，等 reconcile/cancel
Run 终态 ─▶ release(剩余预留) ；unknown 的部分保留到 reconcile（与 core.ts「reservations include unknown until reconcile/cancel」一致）
```

每次 settle 写一条 `UsageEntry`（`run_ref/bot_ref/runtime_kind/route_ref/model_ref/tokens/cost_state/latency_ms/ttft_ms/outcome`），同时写一条 `run_event.v1{kind:'usage.reported', source:'native'}`。这样网关就成为 tokens 的 **L1 native 来源**，transcript 只用来兜底。

### 2.5 生命周期与安全约定

```
控制面启动
  └─ 监听 127.0.0.1:0（随机端口，不复用固定端口；不绑定 0.0.0.0/::）
       └─ 真实 key：控制面内存 ← 加密列（复用连接器凭据存储）；不进 env、不进日志、不进 state 文件
Run 准备
  └─ launch → token(TTL 默认 900s，最长 3600s，可续期至 Run 终态) → 注入执行器 env
Run 进行
  └─ 每次请求：校验链 2.3 → 注入真实 key → 转发 → settle → 回写
Run 终态 / 取消 / 进程退出
  └─ revoke token；删除临时配置目录；release 预留
控制面退出
  └─ 所有 token 失效（只在内存中索引），端口释放；重启后旧 token 全部 401
```

- 本机状态文件（供 hook 或 lares-node 定位网关）`$STATE/gateway.json` 的权限为 0600，内容 `{port,pid,started_at}`，**不含 token 和 key**。这一点与 CrommaCode 的 `state.json` 不同：它把 token 也写进了 state。
- 不记录请求体和响应体（CrommaCode 实测同样不记），只记 usage 和 latency。

### 2.6 第三方凭据导入（非静默）

用户想复用已有 Codex/Claude 登录时：

- 走 `POST /v1/credentials/import`，必须是 owner 会话，并在交互里确认三项：来源（具体文件或钥匙串条目名）、作用域（哪些 Bot/route）、撤销方式。
- 导入写入 `Approval`（Tier 2）与审计日志，并可通过 `DELETE /v1/credentials/{ref}` 撤销。
- **控制面不主动扫描**钥匙串或其他 CLI 的目录。

## 3. brief.v1 即契约

**对应缺口**：L5 要求「重活交给 Codex/Claude Code 在 worktree 里做，结果回到工作和资料」。redesign §二 也说 Bot 能演示，但还不是每天离不开。现在有 `TeamPlaybook`/`TeamHandoffPacket`/`WorktreeLease`，缺两样东西：一是交给执行器的那份说明，二是交付算不算数的门禁。

### 3.1 `assistant.brief.v1`

brief 是一份 Markdown 文件，带 YAML front matter。正文按段落标题解析，6 个必填段缺任何一段，都返回 400 `brief_section_missing`，`details.missing=[…]`。

```yaml
---
schema: assistant.brief.v1
brief_ref: brf_…            # 控制面签发
title: 给 Sonora 合同加 retry
bot_ref: bot_code_partner   # 派活的 Bot（dispatched_by）
runtime_ref: rt_codex       # 期望执行器；auto 交给 Fleet 选机器（fleet-hub「Placement SHALL explain」）
repo: yeisme-agent          # Lares 内登记的仓库标签，不写主机路径
base: develop
lease_mode: isolated_worktree   # 或 inherit_readonly（只读 Reviewer）
budget_minor: 300
approval_tier: 1            # 执行中工具审批的上限，超过即冒泡
bypass: null                # 见 3.5，默认 null
digest_sha256: …            # 规范化正文的摘要；审批与执行都以它为准
---
## 目标          # 一句话可验收的结果
## 文件清单      # 允许改动的路径 glob；越界写入 → file.changed 事件标 out_of_scope 并冒泡审批
## 参照模式      # 要照抄的既有实现：path:line 或 symbol
## 验收命令      # 1–5 条，例如 `bun test tests/foo.test.ts`；只允许 allowlist 前缀（bun/task/go test/cargo test/openspec validate）
## 禁止清单      # 例如：不改 public API、不加依赖、不 push
## 交付格式      # 分支 + Checkpoint + 一段 ≤ 10 行的总结；不得只回「完成」
```

- brief 正文作为 run-artifacts blob 保存，Event Spine 只引用它（`evidence_ref`）。
- 一份 brief 最终会挂到 `TeamHandoffPacket` 上：`packet.brief_ref = brf_…`。Playbook 的某个 stage 可以声明「本 stage 产出 brief」。**不新增编排概念**。

### 3.2 映射

```
1 brief ──▶ 1 ProductRun（spawned_by='brief', dispatched_by=bot_ref）──▶ 1 WorktreeLease（isolated_worktree，分支 lares/brf_<id>）
```

- 获取租约冲突时返回 409 `worktree_lease_conflict`，沿用现有语义，**不排队、不自动另开分支**。
- Reviewer/Verifier 子 Run 使用 `inherit_readonly`，深度 = 父 + 1，**仍然 ≤ 2**。brief 发起的 Run 是 Worker（1）时，它的 Reviewer 是 2，不能再往下派。超限时返回 409 `subagent_depth_exceeded`。

### 3.3 状态机（brief 状态，Run 状态沿用既有）

```
draft ─(validate 6 段 + digest)─▶ pending_approval ─(Approval 通过)─▶ leased ─▶ running
  │                                   │ denied+feedback → draft（回到起草，记 revision）
  │                                   └ denied → rejected
running ─(Run completed + Receipt 齐)─▶ delivered ─(验收命令全绿)─▶ accepted ─(合并门禁)─▶ merged
running ─(Run completed 但无 Receipt)──▶ unknown ─(reconcile)─▶ delivered | failed
running ─(Run failed / 验收红)─────────▶ red(n) ─(n<3 生成 fix brief，同一租约)─▶ running
                                           └ n=3 ─▶ needs_owner（进「今天」，人工接手）
任意 ─(cancel)─▶ cancelled（release 租约与预算）
```

### 3.4 验收门禁：`ExecutionReceipt`

- Run 报 `completed`（包括 Herdr `done` 或执行器自报完成）**只说明进程结束了**。brief 要进入 `delivered`，必须有一份 `ExecutionReceipt`：

```json
{ "schema": "assistant.execution_receipt.v1", "receipt_ref": "rcp_…", "run_ref": "…", "brief_ref": "…",
  "checks": [ { "command": "bun test tests/foo.test.ts", "exit_code": 0, "duration_ms": 8123,
                "stdout_ref": "art_…", "stderr_ref": "art_…", "ran_by": "control_plane", "cwd": "$WT" } ],
  "checkpoint_ref": "refs/pa/checkpoints/<run_ref>/<seq>", "diff_stats": { "files": 3, "added": 40, "removed": 5 } }
```

- **验收命令必须由控制面在租约 worktree 里重跑**（`ran_by:'control_plane'`），执行器自己报的输出只能作为参考。exit code 以控制面实测为准。
- Receipt 缺失、命令超时或进程丢失时，brief 进入 `unknown`，只能通过 `reconcile` 恢复（不变量 2），**不自动重跑执行器**。
- brief 进入 `accepted` 不会让 `Goal` 变成 `completed`。Goal 仍然要单独提交 `CompletionEvidence`，Receipt 可以被引用为其中一条证据（不变量 1）。

### 3.5 Approval 接线

| 节点 | Approval | 说明 |
| --- | --- | --- |
| brief 派发 | Tier 1（`approval_tier ≤ team ceiling` 时可由 Team policy 自动过） | 以 `digest_sha256` 为 guard；正文一改就要重审 |
| 执行中越界写 / 高危工具 | 冒泡到父 Run 与 Team 群聊 | Decline-with-feedback → `run.steered`，Run 保持 `running`（不变量 3） |
| 合并 | **Tier 2**，guard = `payload_digest` + `intent_revision`（`approval-hardening`） | 合并前依次跑 `worktree_busy` → `worktree_dirty` → `worktree_unmerged` 三步门禁；`--no-ff` 合并到 base 后清理租约 |
| Bypass | 用户显式开启的 Tier 2 审批 | 只作用于一个 `brief_ref`，有效期 ≤ 3600s；只免除执行中的 Tier ≤ 1 工具审批，**合并和对外写入照常审批**；每次免审都写审计 `approval.bypassed` |

## 4. 执行器适配层（ACP 式统一宿主）

**对应缺口**：redesign §二 把「执行器（pa-native/Codex/Hermes/worktree）」列为资产，但现状是 `drivers.ts` 中 `capabilities.approvals/streaming/worktree` 基本都写死为 false，`claude_code` 只做探测。资产其实还没有接上。

### 4.1 最小公共契约（扩展 `RuntimeDriver`，不新建接口族）

```ts
interface RuntimeDriver {               // 既有字段保留
  probe(): RuntimeItem;                 // capabilities 真实探测（见 4.2），不得硬编码 true
  sendTurn?(…): Promise<TurnOutcome>;
  onApprovalDecided?(approvalRef, decision, feedback?): void;
  // 新增（均可选，未实现即能力为 false）
  startRun?(spec: { run_ref; brief_ref?; cwd: '$WT'; env: GatewayEnv; resume?: string }): Promise<{ session_ref: string }>;
  events?(session_ref): AsyncIterable<RuntimeEvent>;   // 原生事件 → 4.3 映射 → run_event.v1(source:'native')
  cancel?(session_ref, reason: 'user' | 'budget' | 'kill_switch' | 'lease_lost'): Promise<'cancelled' | 'unknown'>;
}
```

### 4.2 capabilities

`assistant.runtime.v1.capabilities` 扩展为：

```
{ chat, streaming, approvals, terminal_mirror, worktree, slash_commands,   // 既有
  native_events: boolean, hook_events: boolean, transcript: boolean,      // Event Spine 来源层
  gateway_wire: ('openai-responses'|'anthropic-messages'|'openai-chat')[], // 能否走凭证网关
  cancel: 'graceful' | 'kill_only' | 'none',
  resume: boolean, max_line_bytes: number,                                  // stdio 单行上限，默认 16 MiB
  trust_tier: 'T0' | 'T1' | 'T2' }
```

- `gateway_wire` 为空时，执行器**不可用于真实模型 Run**，`probe` 报 `state:'unavailable', detail:'gateway_unsupported'`。理由是不能让执行器回退去读自己的 key。

### 4.3 事件映射表（实现时每个 driver 一张，作为测试 fixture）

| 原生 | `run_event.v1.kind` |
| --- | --- |
| Codex `thread/start` / `turn/start` | `session.started` / `turn.started` |
| Codex `item/started{commandExecution}` / `item/completed` | `command.exec` / `tool.finished` |
| Codex `turn/diff/updated` | `file.changed`（diff 进 blob） |
| Codex 审批请求 `*/requestApproval` | `approval.requested` → 控制面 `Approval` |
| Claude `stream-json` `tool_use` / `tool_result` | `tool.started` / `tool.finished`（`source_call_id = tool_use.id`） |
| Claude `result.usage` | `usage.reported`（网关同时有数据时以网关为准） |
| ACP `session/update{tool_call, tool_call_update}` | `tool.started` / `tool.finished` |
| ACP `session/request_permission` | `approval.requested` |
| `rt_pa_native` SDK 事件 | 1:1 映射 |
| Herdr `state_changed` | 保持 `herdr.state_changed`，投影出 `turn.*` 视图 |

### 4.4 审批回传与取消语义

- **审批回传**：执行器发出的审批请求一律落成控制面的 `Approval`，并冒泡给父 Run。用户的决定经 `onApprovalDecided` 回传；`denied + feedback` 时同时 `steer`。**禁止**用 `--dangerously-skip-permissions`、`approval_policy=never` 之类的启动参数绕过（Bypass 见 3.5，由控制面自动应答，不改执行器参数）。Claude 一律用 `--permission-prompt-tool stdio`，Codex 用 app-server 审批请求。
- **取消语义**：`cancel()` 按以下顺序执行：
  1. 发送协议级取消（Codex `turn/interrupt`、ACP `session/cancel`）；
  2. 等待 5 秒；
  3. SIGTERM；
  4. 再等 5 秒；
  5. SIGKILL。

  返回值 `cancelled` 表示确认已停；`unknown` 表示无法确认副作用，此时 Run 进入 `unknown → reconcile`，**不重派**（不变量 2）。取消后一律 revoke 网关 token。

### 4.5 环境隔离

子进程 env 采用 **allowlist**：`PATH`、`HOME`（指向 Run 临时 HOME）、`LANG`、`TERM`、网关注入的两个变量，以及 driver 声明的少量变量。现有 `codex.ts` 的 env 隔离逻辑统一收敛到适配层的 `scrubEnv()`。父进程的 `*_API_KEY`、`AWS_*`、`GITHUB_TOKEN` 等**一律不继承**。

### 4.6 供应链门禁与信任等级

| 等级 | 来源 | 安装要求 | 默认权限 |
| --- | --- | --- | --- |
| T0 第一方 | `rt_pa_native`（随仓库锁定依赖） | lockfile + `bun run notices` | 可用于所有 Bot |
| T1 签名 | 官方发布的 Codex/Claude Code 二进制 | 版本固定，sha256 写入 Lares 清单；有厂商签名（minisign/codesign）时一并校验 | Bot 档案显式启用 |
| T2 摘要锁定 | 第三方 ACP agent（registry 条目） | 必须是 `binary + sha256`；`npx` 分发必须带 lockfile 与 integrity | 只读或 `inherit_readonly`，升级到写需要 Tier 2 审批 |
| 拒绝 | 缺 sha256、摘要不匹配、要求从网络自举运行时、postinstall 脚本未审 | — | 安装硬失败 |

- 缺 digest 返回 `artifact_digest_missing`，摘要不匹配返回 `artifact_digest_mismatch`，**不提供任何「仍然安装」的降级开关**。
- 不从 nodejs.org 或其他来源下载并自举 Node/Python 运行时；运行时缺失只报 `runtime_missing`，由用户自行安装。
- 安装落在 `~/.local/share/lares/runtimes/<id>/<version>/`，采用原子替换，与 Fleet 的 lares-node 同一约定。

### 4.7 接入一个新执行器的清单

1. 写 `probe()`，真实探测版本与 capabilities，**不允许硬编码 true**。
2. 确定 `gateway_wire`。没有就停止接入。
3. 写事件映射表 fixture，用录制的原生事件流做 `bun test` 回放。
4. 接审批回传，包括 decline-with-feedback。
5. 实现 `cancel()`，并给出 `cancelled | unknown` 的判定依据。
6. env allowlist，加一条「父进程 secret 不泄漏」测试。
7. 写供应链条目：版本 + sha256，定信任等级。
8. 补 CLI `runtime probe <ref> --json` 与 MCP `pa://capabilities` 的同源快照测试。

## 5. 克制的遥测：本地用量看板

**对应缺口**：redesign §七「未知花费不显示为 0」，以及商业立场「闭源、不建远端」。CrommaCode 会上报 `install_id`、每日时长和硬件画像；Lares 一样都不做。

- `GET /v1/stats/usage-board?range=7d|30d&group=bot`，返回 `assistant.usage_board.v1`：

```json
{ "schema": "assistant.usage_board.v1", "range": "7d", "currency": "CNY",
  "rows": [ { "bot_ref": "…", "day": "2026-11-15", "runs": 4, "completed": 3, "failed": 1,
              "success_rate": 0.75, "avg_duration_ms": 412000,
              "tokens": { "input": 120000, "output": 18000, "unknown_entries": 1 },
              "cost_minor": 230, "cost_unknown_entries": 1, "denied": { "budget_exhausted": 1 } } ] }
```

- 实现方式：在 `src/stats/rollup.ts` 现有 Bucket 上按 `bot_ref × day` 分组。`unknown` 沿用 `cost_unknown_entries` 单独计数，**不并入合计**；界面显示为「另有 N 次未知」，`success_rate` 分母为 0 时为 `null`。
- 导出：`?format=csv|json`。CLI 为 `bun run cli -- stats board --range 7d --json`，与 MCP 同源。
- **零外传**：不接第三方分析 SDK，不产生 `install_id`，不发 ping，不采集硬件画像。Fleet 遥测只存在自己的 Hub 上（`lares-fleet` §二.4）。
- 多设备：沿用现有设备配对码，同一个 Hub 下的设备看同一份看板，**不建账号中心**。

## 6. 与 `AGENTS.md` 不变量逐条对齐

| 不变量 | 本设计中的落点 | 冲突与取舍 |
| --- | --- | --- |
| 1 Goal 完成门禁 | brief 的 `accepted`/`merged` 和 Run 的 `completed` 都不会推进 `Goal`；`ExecutionReceipt` 只是可以引用的证据 | 无冲突。看板的「成功率」统计的是 Run，不是 Goal，界面文案要分开说 |
| 2 Herdr 故障隔离 / unknown → reconcile | socket 断开只产生 `observability.gap`；缺 Receipt、取消无法确认、网关中途不可达，都进 `unknown`，只靠 reconcile 恢复 | 取舍：网关不可达时**不回退直连 provider**（那样会绕过预算和审计），代价是这个时段内 Run 会停住 |
| 3 委托深度 2 与审批冒泡 | brief Worker = 1，Reviewer = 2；执行器审批一律落成 `Approval` 并冒泡；Bypass 只免 Tier ≤ 1，有时效、有审计 | 取舍：不学蜂群那种「一只蜂再派蜂」，fix brief 复用同一个 Run 树，不加深度 |
| 4 Worktree 租约与 Checkpoint | 一个 brief 一个租约，冲突返回 409；Checkpoint 写隐藏 ref；合并前走三步门禁，再以 Tier 2 审批 `--no-ff` 合并 | 取舍：CrommaCode 的 `.claude/worktrees/bee-<name>` 写在仓库内部，Lares 沿用现有租约路径与 `lares/brf_<id>` 分支，不往仓库里写执行器专属目录 |
| 5 CLI/MCP 同源 | 每个新端点都有 `pa` 子命令（`run events`、`gateway tokens`、`brief submit/show`、`runtime probe`、`stats board`）和对应的 `pa.execute` action card，五种输出模式齐全 | 网关 launch 不对 CLI/MCP 开放写入（防止从外部签发 token），只读列出 token_ref/scope/expires_at |

## 7. 不采纳项及理由

| CrommaCode 的做法 | 不采纳的理由 | Lares 的替代 |
| --- | --- | --- |
| Game View：像素办公室、街区、精灵图首页 | 2026-11-09 用户已否决基地类首页，剧场已冻结；这会继续加重「广度大于深度」 | 事件只进「工作」场景的 Run 回放和时间线 |
| `sponsor/boards|quote|checkout` + Stripe 赞助位 | 自托管单人、闭源、没有广告商业模式；广告面还会引入对外请求 | 不提供任何付费展示面 |
| worker 硬编码 `--dangerously-skip-permissions` | 审批是 Lares 的核心资产；默认免审等于把对外写入的决定交给模型 | 冒泡审批，加有时效、可审计的单 brief Bypass |
| ACP 安装器缺 sha256 时「installing unverified」，从 nodejs.org 自举 Node 再 `npm install` | 静默降级的供应链等于没有门禁 | 缺 digest 硬失败，不自举运行时，按信任等级分级 |
| `/bees/ping` 上报硬件画像，加 `install_id` 遥测 | 违反「不往厂商上报任何东西」（lares-fleet 空白点 ④） | 纯本地看板，可导出 |
| `security find-generic-password` 静默读取 Claude Code OAuth | 读取他人凭据未经同意；作用域不清，无法撤销 | 显式导入：征询、限定作用域、可撤销，并走 Tier 2 审批 |
| `state.json` 把 launch token 和端口一起落盘 | token 落盘会扩大泄露面 | `gateway.json` 只存 port/pid，token 只在内存 |
| hook 和 transcript 都计 usage | 双计 | 每个 turn 一条 `usage.reported`，按层级升级，hook 不计 tokens |
| **`cromma-tunnel`**（X25519 + HKDF-SHA512，内层 AES-256-GCM，外层 XChaCha20-Poly1305） | 它要解决的是「浏览器到厂商后端之间抗 DPI」。Lares 是自托管，浏览器到自己的 Hub 走标准 TLS 就够了。自造协议需要自己维护密钥轮换、重放防护和实现审计，而 CrommaCode 本身连证书 pinning 都没有，叠加一层自研加密只会制造「看起来很安全」的错觉。技术上可以复现，但场景不成立，维护成本也不值得 | 跨网访问走既有反代约定（HTTPS，可选 Tailscale）加设备配对码；Fleet 节点走 SSH（`fleet-hub` 的 hardened SSH 要求） |
| 蜂群 worktree 放在仓库内 `.claude/worktrees/` | 与仓库内容混在一起，会污染 `git status` 和工具扫描 | 沿用 `WorktreeLease` 的外置路径 |

## 8. 开放问题（不阻塞本 change，默认值已定）

- hook 旁路需要往执行器配置里写 hook 条目，这和「不写执行器配置」矛盾。**默认做法**：只往 Run 临时 HOME 里的配置写 hook，用户的全局配置一律不动；执行器不支持临时 HOME 时，就不启用 hook 层（`hook_events:false`）。
- 网关 wire 的转换（Responses ↔ Messages）**默认不做**：每个 wire 原样透传到同族 provider，跨族路由交给 Aigora。
