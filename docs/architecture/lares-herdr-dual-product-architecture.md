status: draft
owner: agent/lares
updated: 2026-12-03
openspec: —

# Lares 与 Herdr 双产品独立演进及显式桥接架构设计

> **文档性质**：面向生产级的架构设计规范（R1 架构交付物）。本文严格区分**当前仓内已实证现状**与**目标演进架构**；涉及的源码路径、符号名、协议方法与 `herdr 0.9.5` CLI 行为均经 `/Users/yeisme/workspace/lares` 仓内源码及本机 CLI 实测核验。
> **设计原则**：**Lares** 必须作为 100% 不依赖 Herdr 或 Git 的通用 Agent Team 与 Agent Bots 控制面独立成立；**Herdr** 必须作为 100% 不依赖 Lares 的终端 / Worktree / 宿主执行层独立成立；两者联动时仅通过 `Lares ControlPlane -> FleetHub -> lares-node (lares.node.v1 stdio NDJSON) -> Herdr Adapter` 单一受控通道协同，做到契约显式、失败可对账、断联可独立降级。

---

## 1. 现状诊断：三路并发耦合、协议失配与研发域过耦合

当前 `lares` 控制面与 `herdr` 宿主层之间的边界处于“历史 `hc`（`herdr-core`）抽象未退场、真实 `herdr 0.9.5` 协议未对齐、`lares-node` 单通道未收口”的三重撕裂状态，直接阻碍两款产品各自向生产级演进。

### 1.1 `herdr.sock` 三路直连分裂与死代码悬置

控制面与本机 `herdr.sock`（`/Users/yeisme/.config/herdr/herdr.sock`）之间目前存在三条互不协调的并发链路：

1. **链路一（主进程默认直连）：`SocketHerdrCoreClient`**
   - `server/src/main.ts:60` 调用 `createDefaultHerdrCoreClient()`（定义于 `server/src/runtime/herdr-core.ts:889-894`），在未显式设置 `HERDR_PROTOCOL=hc` 时默认实例化 `SocketHerdrCoreClient`，由服务端进程**直接拨号**本机 `herdr.sock`。
   - 与此同时，仓内已实现的统一数据面适配器 `FleetHerdrCoreClient`（`server/src/runtime/fleet-herdr-client.ts:30-205`）在全仓没有任何业务模块导入或接线，`server/src/main.ts` 从未将其接入 `ControlPlane`。
   - 此外，`FleetHerdrCoreClient` 即使未来接入，当前也仅使用进程内内存 `Map`（`labelsByTerminal`、`parentByTerminal`、`templateByTerminal`，见 `fleet-herdr-client.ts:32-34`）保存终端谱系与标签，进程重启即丢失。
2. **链路二（工作区投影旁路）：`HerdrWorkspaceSync` 与 `AcpHerdrMirror`**
   - `server/src/main.ts:175-177` 在 `PA_RUNTIME_HERDR_LIVE=1` 时独立拉起 `startHerdrWorkspaceSync(control, owner, new HerdrWorkspaceClient(herdrWsSocket))`（`server/src/runtime/herdr-workspace.ts`），另开一条 socket 连接周期性轮询 `herdr.sock` 并向 `control.store.herdrPanes` 注入投影状态。
   - `server/src/main.ts:179-187` 在 `PA_ACP_HERDR_MIRROR=1` 时挂载 `AcpHerdrMirror`，同样依赖 `control.herdrWorkspace` 直接操控本地 Herdr 工作区（打开 `"lares 镜像"` 只读/交互尾随标签页）。
3. **链路三（Node 数据面通道）：`lares-node` `herdr.Executor`**
   - `node/cmd/lares-node/main.go:76-92` 通过 `newServer()` 装配 `executor.NewHybrid(herdr, native)`，其中 `node/internal/herdr/herdr.go` 通过短连接 RPC (`call()`) 与长连接 `events.subscribe` (`watchOnce()`，`herdr.go:583-636`) 独立访问 `~/.config/herdr/herdr.sock`。

**架构后果**：同一台宿主机上，Bun 控制面（两套客户端）与 Go `lares-node` 各自维护独立连接与缓存状态；一旦切换为远程 SSH 节点或需要持久化谱系，`SocketHerdrCoreClient` 与 `HerdrWorkspaceSync` 便彻底失效或产生脑裂。

### 1.2 `node/internal/herdr/` 与真实 `herdr 0.9.5` 协议失配

本机实测 `herdr --version` 为 `herdr 0.9.5`（`herdr status` 显示 `protocol: 22`、`endpoint_protocol_generation: 1`、`socket: /Users/yeisme/.config/herdr/herdr.sock`）。核对 `node/internal/herdr/` 源码与 `herdr 0.9.5` CLI / `herdr api schema --json`（10,759 行 JSON Schema）发现两处明确契约失配：

| 位置 | 当前 `lares-node` 实现 | `herdr 0.9.5` 实测协议/CLI 事实 | 运行时后果 |
|---|---|---|---|
| `node/internal/herdr/attach_unix.go:153` (`AttachHerdrPTY`) | `exec.Command(resolvedBin, "attach", "--pane", paneID)` | `herdr 0.9.5` **不存在**顶层 `herdr attach` 子命令（`herdr attach --help` 回退至根帮助菜单）；真实命令为 `herdr agent attach <TARGET> [--takeover]` | 在真实主机调用 `herdr_attach` 流式透传直接失败；`node/internal/server/raw_stream_test.go:242` 仅用伪造 Python 脚本掩盖了该缺陷 |
| `node/internal/herdr/herdr.go:507-524` (`Executor.Resize`) | 向 `herdr.sock` 发送 `pane.resize` RPC，携带 `{"pane_id": pane, "cols": cols, "rows": rows}` | `herdr pane resize --help` 要求 `--direction <left\|right\|up\|down> --amount <FLOAT>`，用于布局分屏比例调整，不接受绝对字符行列 `cols`/`rows` | 必然被 Herdr 拒绝并映射为 `proto.CodeUnsupported`（`herdr pane.resize does not accept cols/rows`），浏览器终端无法调整绝对 PTY 窗口尺寸 |

### 1.3 `HerdrReconcilePort` 依赖不存在的 `hc` 持久化标签

- `server/src/run-kernel/herdr-reconcile.ts:10-42` 定义的 `HerdrReconcilePort.inspect()` 强依赖 `this.herdr.mode === 'cli'`，且在第 30–38 行校验终端对象的 `labels` 字段（`labels.pa_run`、`labels.run_ref`、`labels.command_ref`、`labels.effect`、`labels.reconcile_outcome`、`labels.settled === 'true'`）。
- **事实核验**：`herdr 0.9.5` socket API（Protocol 22）原生的 `pane` 模型与 `AgentSessionInfo`（`kind: id | path`）并不持久化 `hc`（`herdr-core`）时代的自定义 KV `labels`。`SocketHerdrCoreClient.setLabels()`（`server/src/runtime/herdr-core.ts:545-553`）与 `FleetHerdrCoreClient.setLabels()`（`server/src/runtime/fleet-herdr-client.ts:134-145`）都只是把 `labels` 写入本地进程内存 `Map`。
- **架构后果**：控制面一旦重启或发生进程故障转移，内存中 `labels` 清零，导致所有进入 `unknown` 态的 Run 在调用 `HerdrReconcilePort.inspect()` 时永久返回 `terminal_not_bound_to_original_command` -> `insufficient`，对账机制在真实生产环境中退化为死结。

### 1.4 通用 Agent Team / Bots 控制面被研发流水线硬编码锁死

`server/` 的核心编排抽象将软件研发（Git Worktree + CLI Coding Terminal）作为前提条件写入了必经路径：

1. **`ReceiptGate.verify()` 强制 Git Worktree 租约**：
   - `server/src/run-kernel/receipt-gate.ts:56-78` 第 60–65 行强制通过 `this.options.leases.read(input.worktree_ref, input.owner_ref)` 读取 `WorktreeLease`；若 `!lease?.local_dir || lease.lease_status !== 'active' || lease.active_writer_run_ref !== input.run_ref`，立即调用 `markUnknown(run, 'receipt_gate_lease_missing')` 并返回 `reconcile_required`。紧接着第 66 行使用 `BunAcceptanceRunner` 在 `lease.local_dir` 执行 `AcceptanceCommand` shell 命令。
   - 这导致任何**无代码仓库、无本地目录**的通用任务（如行业调研、财务报销审核、客服工单分诊、跨连接器简报生成、多模态内容生产）无法走通 `RunKernel` 的回执验收闭环。
2. **`TeamPlaybook` 与 `createTeamFromPlaybook` 强制 `herdr_template` 与 4 席位研发角色**：
   - `server/src/team-playbooks.ts:6-19` 的 `TeamPlaybookStage` 将 `herdr_template: string` 和 `worktree_mode: WorktreeMode` 设为必填字段；第 92–256 行甚至连 `daily-triage-digest`、`manga-drama-crew`、`script-writers-room`、`executive-office-loop` 这类非研发剧本都被迫绑定 `herdr_template`（如 `pa-lead`、`pa-researcher`、`pa-implementer`、`pa-reviewer`、`pa-verifier`）。
   - `server/src/teams/from-playbook.ts:15-24` 将所有剧本角色映射压缩到 4 个固定席位 `type Seat = 'lead' | 'researcher' | 'implementer' | 'reviewer'`（第 25 行强制 `verifier` 共用 `reviewer` 席位）。
3. **控制面结构多岛分裂**：
   - 多智能体编排并存 3 套模型（`teams/`、`social/` 18 张 `docTable`、`scenarios/`）；
   - 调度/事件循环并存 4 套引擎（`runtime/scheduler.ts`、`routines/`、`events/`、`proactive/`——后者挂在 HTTP 路由但未被 `scheduler.ts` 周期驱动）；
   - 连接器/通道并存 3 套体系（`connectors.ts`、`connectors-office/`——部分适配器硬编码 `'not_configured'`、`channels/`）；
   - 鉴权停留在单人 `PA_OWNER_REF` 模型（`server/src/http/auth.ts:119` 在 `proxy` 模式下非 `PA_OWNER_REF` 直接返回 404），缺乏多用户/团队 RBAC 与权限委托链。

---

## 2. 独立产品设计 A：Lares（通用 Agent Team 与 Agent Bots 控制面）

### 2.1 产品定位与市场锚点

**Lares 是面向个人操作者与多成员组织的通用 Agent Team 与 Agent Bots 控制面及协作平台（Control Plane & Collaboration OS）**。

结合 2026 年 8 款对标产品的横向经验（参见 `docs/design/lares-herdr-market-research-2026.md`）：
- 吸收 **OpenClaw** 的“多渠道绑定（Channel Bindings）+ 常驻授权账本（Standing-Grant Ledger）”与 **Hermes** 的“零历史泄漏子代理委托 + `/memory approval` 写门禁 + `top_level_only` 审批防越权 + 零 LLM 确定性脚本巡检”；
- 吸收 **Linear** 的“Triage 收件箱门控 + Agent 作为一等 `actor` 同事 + 5s ACK / 10s 心跳 SLA + AIG 状态透明原则”；
- 吸收 **Claude Desktop** 的“Artifacts / PromptApps 分栏与权限分级安装 + `.mcpb` 可视化零 JSON 连接器管理”与 **Raycast** 的“全局悬浮命令栏 `@` 引用 + 表单化 MCP 参数补全（Elicitation）+ 团队共享预设”；
- 吸收 **Cindy** 的“桌面与移动端统一指挥中心 + 弱网断联状态可观测”与 **T3** 的“极速双栏与两级配额可见性”；
- **明确剔除**：避免如 **OpenClaw** 般将高危本地执行端口直接暴露在网关层，同时避免如 **Orca / T3 Code** 般把控制面绑定到 Git worktree 与 IDE 研发语义。

### 2.2 目标用户画像（Target Personas）

1. **一人公司主理人与知识工作者（Solo Operator / Knowledge Worker）**：组建研究助理、日程秘书、收件箱分诊员、财务记账员等持久化 Bot 团队，跨飞书/Slack/Telegram/邮件与桌面端协同，7×24 小时推进周期性事务与长程研究。
2. **跨职能业务与运营团队（Cross-Functional Ops / Product / Growth Teams）**：在共享 Workspace 下配置多成员 RBAC、部门级 Agent Team 与审批委托链，让 Agent 直接接入 CRM/工单/知识库/文档流程，由人类承担最终决策责任。
3. **跨载体开发者（Polyglot Builder — 作为多种工作流之一）**：当且仅当任务涉及代码仓库与远程终端执行时，Lares 将具体工作区执行委托给绑定的 **Herdr / `lares-node`**，而预算、审批、团队协同与交付汇总仍留在 Lares 控制面。

### 2.3 核心对象模型（Core Object Model）

Lares 独立运行时**不假设存在 Git、本地代码目录或 Herdr 守护进程**。其完整控制面对象模型由以下九大核心实体构成：

```mermaid
flowchart TB
    Org["Workspace / Org + RBAC<br/>(owner | admin | operator | viewer)"]
    Triage["TriageIntake 门控收件箱<br/>(外部IM/Webhook/邮件/手动唤起)"]
    Goal["Goal / Task 工作图"]
    Team["AgentTeam + GroupThread<br/>(DAG 依赖 / 仪式 / Handover)"]
    Bot["BotProfile<br/>(能力 / 工具策略 / 记忆域 / 预算)"]
    Run["Generalized Run<br/>(ExecutionLease + VerificationStrategy)"]
    Ckpt["RunCheckpointStore<br/>(非Git步骤快照 / Resume / Fork)"]
    Asset["Unified Asset Hub + Memory Vault<br/>(Skills / PromptApps / /memory approval)"]
    Trigger["Unified Trigger Engine<br/>(Cron / Webhook / Event / No-LLM Script)"]
    GW["ChannelGateway + ConnectorCenter<br/>(双向会话 / OAuth Vault / Elicitation)"]
    Ledger["Cost & Budget Ledger<br/>(预扣费 / 软硬上限 / 不可变审计)"]

    Org --> Triage
    Org --> Team
    Org --> Bot
    Org --> Asset
    Org --> GW
    Triage -->|Accept / Route| Goal
    Trigger -->|Cron / Event / Webhook| Triage
    GW -->|Inbound Message| Triage
    Goal --> Team
    Goal --> Run
    Team -->|Member Assignment| Bot
    Team -->|Subagent / Stage| Run
    Bot --> Run
    Run -->|Step Snapshot| Ckpt
    Run -->|Tool / MCP / Model| GW
    Run -->|Budget Check| Ledger
    Run -->|Read / Write Gate| Asset
    Team -->|Deliverable| Asset
    GW -->|Outbound Card / Reply| Org
```

各核心对象职责与契约边界如下：

1. **`Workspace / Org` 与 `RBAC`（替代单一 `PA_OWNER_REF`）**
   - 从当前单主权表（`auth_owners`、`http/auth.ts:119`）演进为 `workspaces` + `workspace_memberships` + `role_bindings`。
   - 标准角色：`owner`（计费、永久授权、成员管理）、`admin`（连接器/Bot/Team 配置、配额分配）、`operator`（分派任务、审批 Tier 1–2 请求、管理自有记忆与草稿）、`viewer`（只读看版、审阅交付物）。
   - 细粒度 ACL：支持 `bot_acl`、`tool_acl`、`connector_acl` 与多级 `approval_delegation_chain`（例如金额或外发风险超过阈值时自动升级至 `admin`/`owner`）。
2. **`BotProfile`（一等数字同事档案）**
   - 定义 Bot 的岗位职责（通用岗位如研究分析、客服分诊、文档归档、法务初筛、采购对账、研发协助等，不再局限于 `BOT_JOBS` 7 个硬编码枚举）、能力标签（`capabilities[]`）、默认绑定运行时（`runtime_binding: 'bot_llm' | 'acp' | 'mcp_workflow' | 'herdr_terminal' | 'native_pty'`）、模型路由偏好、允许调用的工具/连接器白名单、常驻授权引用（Standing Grants）及独立记忆域（`memory_scope`）。
3. **`AgentTeam` + `GroupThread`（收敛 `teams/`、`social/`、`scenarios/` 为单脊柱）**
   - 将当前分裂的 `teams/`（执行/深度/预算治理）、`social/`（`OrgSpace`/`GroupThread`/协作仪式/GenUI）与 `scenarios/`（垂类会话）收敛为唯一权威模型：
     - **`AgentTeam`**：持有成员列表、角色与能力匹配规则、DAG 依赖拓扑（替代固定 4 席位 `Seat`）、跨成员交接协议（`TeamHandoffPacket`）、深度与循环守卫（`MAX_SUBAGENT_DEPTH` + `LoopGuard`）、团队预算池。
     - **`GroupThread`**：承载人类与多 Bot 的统一群组协作上下文，支持结构化协作动作（`/standup`、`/split`、`/debate`、`/handoff`、`/whisper`）、`NeedsYou` 阻塞卡片与产物定位卡片，同时支持无仪式感的直连异步流水线执行。
4. **`TriageIntake` 与 `Goal / Task`（对齐 Linear Triage 纪律）**
   - 所有外部来信（飞书/Slack/Telegram/邮件）、Webhook 触发、定时巡检发现及全局悬浮栏速记，先进入 **`TriageIntake`** 队列（状态：`pending_triage | accepted | snoozed | declined | duplicate`），不直接污染执行队列。
   - 经人工确认或确定性 Triage Rule 自动匹配后，晋升为结构化 `Goal` 与可拆解 `Task`（支持列表、看板、DAG 依赖图与交付物追踪）。
5. **泛化 `Run`、`ExecutionLease` 与 `VerificationStrategy`（解耦 Git 与 Herdr）**
   - 移除 `Run` 对 `worktree_ref`、`herdr_terminal_id` 与 `herdr_template` 的强绑定。
   - 引入泛化租约与验收策略：
     - **`ExecutionLease`**：按执行方式分为 `control_plane_memory`（纯控制面内存/DB 会话，无需宿主机目录）、`artifact_sandbox`（受控产物沙箱目录）、`connector_session`（外部 SaaS/API 事务会话）或 `host_worktree`（仅当桥接 Herdr/`lares-node` 时申请）。
     - **`VerificationStrategy`**：替代单一的 `BunAcceptanceRunner`，支持 4 类可组合验收策略：
       1. `structured_output_schema`：校验 Bot 产出的 JSON/Markdown 结构化 Schema 与引用完整性；
       2. `tool_receipt`：校验外部连接器/API 返回的幂等单号或 HTTP 写回回执；
       3. `human_attestation`：由授权审阅人通过审批卡片签署确认；
       4. `worktree_command`：仅在启用宿主/代码扩展时在 `host_worktree` 内执行测试命令（复用现有 `ReceiptGate` 语义）。
6. **非 Git 持久化检查点 `RunCheckpointStore`**
   - 将已存在于 `server/src/run-kernel/checkpoint.ts`（当前仅写 `assistant_state`、未接入 `AgentTeam`/`Run` 主调度恢复）升级为所有通用 Run 的一等恢复机制：每步工具调用或模型回合原子写入 `messages_snapshot`、`tool_ledger`、`scratchpad`、`token_usage`、`guard_state`。
   - 支持崩溃后 `resumeFromLatest()` 精确续跑、任意步骤时间旅行分叉 `forkFromCheckpoint()`，彻底独立于 Git `refs/pa/checkpoints/`。
7. **统一资产中心（Unified Asset Hub）与 `/memory approval` 门禁**
   - 收敛 `apps/web/src/pages/library/`：聚焦通用 Agent Team / Bots 核心资产——**Skills (`SKILL.md`)**、**PromptApps / Artifacts（带权限分级的可复用产物与微应用）**、**Context Packs（项目资料包）**、**Transcripts（会话实录）** 与 **Memory Vault（团队/个人/Bot 三层记忆）**。
   - 落地 Hermes 式 **`/memory approval` 写门禁**：Bot 自主提炼的长期记忆、行为规则或 Prompt 修改默认进入待审建议队列（`assistant_steward_proposals` / `memory_proposals`），经人类确认后才写入可信上下文，防止间接 Prompt 注入污染持久记忆。
8. **统一触发与调度引擎（Unified Trigger / Cron / Webhook Engine）**
   - 将当前分裂的 `runtime/scheduler.ts`、`routines/`、`events/`、`proactive/` 合并为单一持久化调度内核。
   - 支持四类触发源：`cron`（IANA 时区与 DST 感知）、`once`、`webhook`（HMAC 验签）、`event`（内部 `AgentEventBus` 领域事件）。
   - 支持三类目标：`bot_ref`、`team_ref`、`workflow_ref`；内置 **Zero-LLM Script Mode**（先跑低成本确定性探针/规则，仅命中条件时才唤醒 LLM Bot）、退避重试、DLQ 死信重放与静默时段（Quiet Hours）流控。
9. **`ChannelGateway`、`ConnectorCenter` 与 `Cost & Budget Ledger`**
   - **连接器与通道网关**：合并 `connectors.ts`、`connectors-office/` 与 `channels/` 为单一 `ChannelGateway`（双向消息路由、会话线程与 Bot/Team 绑定、交互审批卡片、可配置 DLP 脱敏策略而非死锁为纯计数摘要）+ `ConnectorCenter`（加密凭据库、OAuth 自动刷新、健康探针、熔断器、`.mcpb` 一键安装包及表单化 MCP 参数补全）。
   - **成本与配额账本**：统一 `usage/`、`routines/budgets.ts` 与 `gateway/`，实现调用前预算预扣（Reservation）、多模型供应商（OpenAI/Anthropic/Google/BYOK/本地）统一口径计量、两级配额窗口（短周期突发 + 月度总量）及按组织/团队/Bot 维度的硬/软上限控制。

### 2.4 Lares 独立用户旅程（100% 脱离 Herdr 与 Git 闭环）

以下完整端到端用户旅程在**无本机 `herdr` 进程、无 `lares-node`、无任何 Git 仓库**的纯云端或桌面本地 PGlite 环境下即可闭环运行：

1. **阶段一：冷启动与工作区引导（Onboarding）**
   - 用户启动 Lares（Web 或 MyGo Desktop 本地 PGlite 守护进程），创建 Workspace（`owner` 身份），在系统设置完成 BYOK 模型密钥配置或 OAuth 登录，并在 `ConnectorCenter` 通过可视化向导绑定飞书、Email 与知识库 MCP（无需手写 JSON）。
2. **阶段二：组建通用 Bots 与 Agent Team**
   - 用户在 `/bots` 与 `/teams` 使用通用非研发剧本（如「每日信息分诊与简报组」「客户反馈洞察小组」）或自定义 DAG，创建 3 个 Bot：`分诊秘书 Bot`（绑定邮件/飞书只读 MCP）、`行业研究 Bot`（绑定检索与文档分析工具）、`汇报编辑 Bot`（绑定结构化报告生成与飞书卡片投递），设定团队日预算上限（如 `$5/day`）与 `MAX_SUBAGENT_DEPTH = 2`。
3. **阶段三：Triage 进件与任务分派（Triage & Dispatch）**
   - **入口 A（自动化触发）**：每日 08:30 统一调度引擎先以 Zero-LLM 模式拉取未读邮件与飞书群消息计数，命中阈值后投递至 `TriageIntake`；或外部 Webhook 自动落入 `TriageIntake`。
   - **入口 B（全局悬浮唤起）**：用户在任意页面按下快捷键唤起 `CenteredAgentBar`，输入 `@研究组 整理本周竞品动态并生成周报`，直接创建 `Goal` 并指派给 `AgentTeam`。
4. **阶段四：协作执行、检查点与分级审批（Execution, Checkpoints & Approvals）**
   - `AgentTeam` 按 DAG 依序唤醒各 Bot 的 `bot_llm` Run（持有 `control_plane_memory` 租约）。每完成一轮工具调用即落盘 `RunCheckpointStore` 快照；若中途浏览器关闭或服务端重启，重启后从最新 Checkpoint 精确续跑，不重复触发已产生外部副作用的工具调用（由 `Outbox` 幂等键保护）。
   - 当 `汇报编辑 Bot` 准备向全员飞书群发送正式周报（Tier 2 外发风险）或提议将某条客户偏好写入团队长期记忆（`/memory approval`）时，执行流挂起并生成审批卡片，推送至 Web `/inbox`、桌面胶囊（`CmdOrCtrl+Shift+J`）及移动端伴侣。`owner` 或受托 `operator` 一键批准；若为子代理发起的权限请求，严格执行 `top_level_only` 守卫（仅允许单次放行，禁止子代理修改全局常驻白名单）。
5. **阶段五：回执验收、交付归档与复用（Verification & Deliverables）**
   - `ReceiptGate` 按团队配置的 `VerificationStrategy`（`structured_output_schema` + `tool_receipt`）校验周报字段完整性与飞书投递回执 `message_id`，生成可审计 `ExecutionReceipt` 并标记 `Goal` 完成。
   - 最终周报自动归档至 `Asset Hub`（支持版本对比与一键分享/导出为独立 PromptApp），过程审计日志与 Token 消耗记录写入 `Cost & Budget Ledger`。全程零终端、零工作树、零 Git 命令参与。

---

## 3. 独立产品设计 B：Herdr（`0.9.5+` 终端 / Worktree / 宿主执行层）

### 3.1 产品定位与市场锚点

**Herdr 是面向开发者的本地与远程多机器终端工作区复用器、Git Worktree 编排器及 CLI Coding Agent 宿主执行层（Terminal / Worktree / Host Execution Layer）**。

其市场锚点对齐 **Orca (`stablyai/orca`)** 与 **T3 Code (`pingdotgg/t3code`)** 擅长的 ADE（Agent Development Environment）执行层能力，但立足于独立原生 Daemon + Unix Socket 架构（`herdr 0.9.5` Protocol 22），**不依赖 Lares 控制面即可独立运作**，对 Lares 的存在保持零硬编码耦合。

### 3.2 目标用户画像（Target Personas）

1. **并行多分支 AI 编码开发者**：同时在 3–8 个独立 `git worktree` 中驱动 Claude Code、Codex、Pi、OpenCode、Gemini CLI 并行开发、重构与修 Bug，需要零碰撞的目录隔离、共享构建缓存与快捷分屏切换。
2. **重度终端 / SSH 远程工作流工程师**：需要在本地 macOS/Linux 与远程开发机（`herdr machine` / `--remote`）间保持持久化终端拓扑、断线不丢会话以及统一的键盘流操控。
3. **CLI Agent 生态插件定制者**：通过 `herdr plugin` 与 `events.subscribe` 打造定制化的通知（如 `yeisme.feishu-notify`）、状态栏标题（`yeisme.pane-title`）或轻量浏览器侧边伴侣（`devswha.ovis`）。

### 3.3 核心对象模型（`herdr 0.9.5` 实证架构）

基于本机 `herdr 0.9.5` CLI 实测与 `herdr api schema --json`（Protocol `22`、`schema_version: 1`、95+ RPC 方法），Herdr 的核心对象模型包括：

1. **Daemon 与 Socket 通信总线（`herdr.sock` Protocol 22）**
   - 本地 Unix Domain Socket（默认 `/Users/yeisme/.config/herdr/herdr.sock`），支持行分隔 JSON 请求/响应（`request` / `success_response` / `error_response`）及异步流事件（`event` / `subscription_event`）。
   - 核心控制域涵盖：`ping`、`session.snapshot`、`workspace.*`、`worktree.*`、`tab.*`、`pane.*`、`layout.*`、`agent.*`、`events.subscribe`、`events.wait`、`integration.*`、`plugin.*`。
2. **拓扑树：`Workspace` -> `Tab` -> `Pane`**
   - **`Workspace`**：逻辑项目空间（`workspace list|create|get|focus|rename|report-metadata|close`），可配置终端标题模板与状态栏聚合 token（`config.toml` 支持 `$summary`、`machine`、`workspace`、`tab`、`agent`、`branch`、`git_status`）。
   - **`Tab`**：工作区内的标签页容器（`tab list|create|get|focus|rename|close`）。
   - **`Pane`**：最小 PTY 执行单元（`pane list|current|get|layout|process-info|neighbor|edges|focus|resize|read|input|split|swap|move|close|send-text|send-keys|wait-output|run|report-agent|report-agent-session|release-agent|report-metadata`）。
   - 注：`pane.resize` 语义为拓扑分屏比例调整（`--direction <left|right|up|down> --amount <FLOAT>`），并非独立裸 PTY 的 `TIOCSWINSZ` 绝对行列设置。
3. **`Worktree` 生命周期与共享缓存钩子**
   - 原生提供 `herdr worktree list|create|open|remove` 管理多泳道隔离目录。
   - 演进方向（对标 Orca `orca.yaml`）：在项目级配置中支持声明式共享缓存/依赖目录链接（如 `node_modules`、`.cache`、`.venv`）以及 worktree 创建/验证/清理生命周期钩子，避免多分支并行时的重复依赖安装开销。
4. **多 CLI Agent Harness 与生命周期状态机**
   - `herdr agent start` 原生支持 **24 种 CLI 编码 Agent**（实测：`pi, claude, codex, gemini, cursor, devin, agy, cline, omp, mastracode, opencode, copilot, kimi, kiro, droid, amp, grok, hermes, kilo, qodercli, qwen, letta, maki, muse`）。
   - `herdr integration` 已支持 18 种 Agent Hook 集成（本机实测已安装：`pi` v9、`claude` v11、`codex` v10、`opencode` v13、`cursor` v2、`antigravity-cli` v4）。
   - 标准生命周期事件与状态枚举：
     - `AgentStatus`：`idle | working | blocked | done | unknown`
     - 核心事件：`PaneAgentStatusChangedEvent`、`PaneOutputMatchedEvent`、`PaneScrollChangedEvent`、`pane.agent_detected`
     - 会话句柄：`AgentSessionInfo`（`kind: 'id' | 'path'`），用于会话恢复（`session.resume_agents_on_restore = true`）与跨端追踪。
   - 标准终端接管：`herdr agent attach <TARGET> [--takeover]` 直接接管运行中 Agent 的交互控制台。
5. **远程机器管理（`machine` / `--remote`）与插件运行时（`plugin`）**
   - `herdr machine`（`list|status|reconnect|add|rename|remove|enable|disable`）与全局 `--machine <label-or-id>`、`--remote <target>` 参数支持跨 SSH 节点调度远程 Herdr 实例。
   - `herdr plugin` 运行时（配置于 `~/.config/herdr/plugins.json`）支持 GitHub 插件与本地插件（如 `devswha.ovis`、`yeisme.feishu-notify`、`yeisme.pane-title`），可订阅事件并渲染插件面板或外部推送。

### 3.4 Herdr 独立开发者用户旅程（100% 脱离 Lares 闭环）

以下完整开发旅程仅使用本地/远程 `herdr` CLI 与终端，**完全不需要安装或启动 Lares**：

1. **多泳道工作树并行开发**：开发者在终端进入代码仓库，执行 `herdr worktree create feat-auth` 与 `herdr worktree create fix-cache`，Herdr 自动切出隔离分支并（按项目钩子）挂载共享构建缓存，同时在独立 Workspace Tab 中打开对应工作目录。
2. **多 Agent 启动与分屏编排**：开发者使用 `herdr pane split` 划分左右窗格，分别执行 `herdr agent start claude` 与 `herdr agent start codex`，并通过 `herdr pane resize --direction left --amount 0.1` 微调分屏比例；或由编排脚本（如 `herdr-worktree-parallel-delivery` SOP）自动启动主控与验证 Agent。
3. **无阻塞监督与介入接管**：Agent 运行期间，状态通过 Hook 与 OSC/输出检测实时更新为 `working` / `blocked` / `done`；`yeisme.pane-title` 自动更新窗格标题，`yeisme.feishu-notify` 在状态卡住（`blocked`）或完成（`done`）时推送飞书通知。开发者需要人工交互确认时，直接执行 `herdr agent attach <TARGET>`（必要时 `--takeover`）接管原始控制台，处理完毕后脱离，后台进程不中断。
4. **跨机延续与会话恢复**：开发者通过 `--machine dev-linux` 或 `--remote gpu-box` 操作远端机器上的 Herdr 工作区；本地重启后依靠 `session.resume_agents_on_restore = true` 与 `AgentSessionInfo` 自动恢复现场与 Agent 上下文。全程零 Lares 依赖。

---

## 4. 双产品显式桥接架构（Bridged Interconnection Architecture）

当开发者或组织希望将 Herdr 的本机/远程工作树与 CLI Coding Agent 执行力纳入 Lares 的团队编排、审批账本与统一看板时，双产品通过**单一显式桥接通道**协同工作。

### 4.1 单一通道拓扑与直连旁路清理

**唯一合法拓扑（Single-Path Topology）**：

```mermaid
flowchart LR
    subgraph Lares["Lares 控制面 (Server + Web + Desktop + Mobile)"]
        CP["ControlPlane / RunKernel"]
        FH["FleetHub (server/src/fleet/service.ts)"]
        FHClient["FleetHerdrCoreClient (持久化 DB 元数据)"]
        WebFleet["apps/web/src/pages/fleet/<br/>(懒加载 @xterm/xterm + 栅格逃生口)"]
    end

    subgraph Node["lares-node (Go CGO_ENABLED=0, 零监听端口)"]
        NL["lares.node.v1 stdio NDJSON<br/>(本地子进程 / SSH BatchMode=yes)"]
        Hyb["executor.Hybrid"]
        Nat["Native PTY (/dev/ptmx)<br/>pty_mode=raw 精确 cols×rows"]
        HAdp["Herdr Adapter (node/internal/herdr)<br/>可选 Provider"]
    end

    subgraph Host["宿主环境 (可选存在)"]
        HSock["~/.config/herdr/herdr.sock<br/>(herdr 0.9.5 Protocol 22)"]
        HPanes["Herdr Workspaces / Worktrees / 24 CLI Agents"]
        DirectCLI["裸 PTY / Shell / CLI 进程"]
    end

    CP --> FHClient
    FHClient --> FH
    WebFleet -->|REST / WS Ticket| FH
    FH <-->|stdin/stdout NDJSON<br/>4 MiB MaxFrame| NL
    NL --> Hyb
    Hyb -->|Herdr 可用且非 raw 独占| HAdp
    Hyb -->|Herdr 不可用 / dsh / pty_mode=raw| Nat
    HAdp <-->|本地 Unix Socket| HSock
    HSock --> HPanes
    Nat --> DirectCLI
```

**必须废止的直连旁路与重构动作**：
1. **下线服务端直连 `herdr.sock`**：废弃 `server/src/runtime/herdr-core.ts` 中的 `SocketHerdrCoreClient` 与 `HcHerdrCoreClient` 在主进程的默认接线（`server/src/main.ts:60`），改由 `FleetHerdrCoreClient` 通过 `FleetHub` 下发与观测。
2. **收敛 `HerdrWorkspaceSync` 与 `AcpHerdrMirror`**：退役 `server/src/main.ts:175-177` 独立开启 `HerdrWorkspaceClient(herdrWsSocket)` 的直连轮询；原本依赖它的工作区投影与 `AcpHerdrMirror` 只读尾随视图，统一改为订阅 `FleetHub` 经 `lares-node` 上报的 `herdr` 事件投影（`FleetThread` / `HerdrAgentProjectionItem`）。
3. **持久化 `FleetHerdrCoreClient` 元数据**：将 `FleetHerdrCoreClient` 当前存放在内存 `Map` 的 `parentByTerminal`、`templateByTerminal`、`labelsByTerminal` 迁移至 Lares 数据库（如扩展 `assistant_runs` / `assistant_herdr_bindings` 持久化表），确保服务端重启后谱系、模板与关联 `run_ref` 不丢失。
4. **收口多机通信协议**：无论是本机 `mach_local` 还是远程 SSH 宿主机，Lares 控制面**一律不直接连接 `herdr.sock` 或开放节点监听端口**，全部经由 `FleetHub -> NodeLink`（`server/src/fleet/node-link.ts`）通过受限的 stdio NDJSON（`lares-node serve --stdio`）通信。

### 4.2 显式桥接契约（Bridge Contracts）

两者之间不存在共享内存或隐式标签约定，所有交互归口为 4 组显式契约：

#### 4.2.1 `ExecutionAdapterDispatch` 与 `ExecutionLease`（执行分派与工作树租约）

Lares 仅在某个 `BotProfile` 或 `Run` 的 `runtime_binding` 显式声明为 `herdr_terminal`（或可选 `host_worktree`）时，通过 `FleetHub.dispatch()` 向 `lares-node` 下发边界清晰的任务分派请求：

```typescript
export interface ExecutionLeaseRequest {
  schema: 'lares.bridge.lease.v1';
  lease_ref: string;
  run_ref: string;
  owner_ref: string;
  workspace_id: string;              // Lares RBAC 工作区 ID
  machine_ref: string;               // 'mach_local' 或已配对 SSH 节点
  isolation: 'none' | 'host_dir' | 'git_worktree';
  cwd: string;
  worktree?: {
    repo_root: string;
    branch: string;
    base_branch: string;
  };
  /** 仅允许在显式授权的边界内执行，Herdr 不可反写控制面状态 */
  idempotency_key: string;
  fencing_token: number;
}

export interface ExecutionAdapterDispatch {
  schema: 'lares.bridge.dispatch.v1';
  command_ref: string;
  payload_digest: string;
  run_ref: string;
  lease_ref: string;
  runtime_kind: string;              // 如 'claude' | 'codex' | 'pi' | 'opencode' | 'hermes'
  prompt: string;
  pty_mode: 'auto' | 'raw';          // 需要精确浏览器 cols×rows 时显式走 'raw' (Native PTY)
  parent_agent_session_ref?: string;
  budget_cap_tokens?: number;
  /** 审批冒泡守卫：Herdr/子面板永不允许修改 Lares 全局常驻白名单 */
  approval_policy: {
    bubbling: 'top_level_only';
    allow_permanent_grant_mutation: false;
  };
}
```

#### 4.2.2 `AgentSessionProjection`（对齐 `herdr 0.9.5` 与 Linear 5s/10s SLA）

`lares-node` 将 `herdr.sock` Protocol 22 的 `session.snapshot` 与 `events.subscribe` 翻译为标准 `lares.node.v1` 事件回传 `FleetHub`，消除对 `hc` 虚构标签的依赖：

```typescript
export interface AgentSessionProjection {
  schema: 'lares.bridge.session.v1';
  machine_ref: string;
  terminal_id: string;
  pane_id: string;                   // Herdr 真实 pane_id
  workspace_id: string;              // Herdr workspace_id
  tab_id?: string;
  herdr_agent_target?: string;       // 用于 `herdr agent attach <TARGET>`
  agent_session?: {
    kind: 'id' | 'path';             // 对应 herdr 0.9.5 AgentSessionInfo
    value: string;
  };
  agent_status: 'idle' | 'working' | 'blocked' | 'done' | 'unknown';
  turn_seq: number;
  revision: number;
  /** 控制面持久化绑定（不再依赖 herdr pane labels） */
  bound_run_ref?: string;
  bound_command_ref?: string;
  heartbeat_at: string;              // ISO-8601
}
```

**响应性 SLA（对标 Linear `AgentSessionEvent` 契约）**：
- **5 秒 ACK SLA**：Lares 下发 `ExecutionAdapterDispatch` 后，`lares-node`（及底层 Herdr Adapter）必须在 **5 秒内**返回受理回执（包含真实分配的 `terminal_id` / `pane_id` / `pty_mode`），否则请求标记为超时并进入对账态，绝不盲目二次 `dispatch`。
- **10 秒活动心跳 SLA**：运行态会话须在 **10 秒窗口内**产生结构化状态变更、输出摘要帧或保活心跳（对应 `sysinfo` 10s 遥测节奏与 `PaneAgentStatusChangedEvent`）；超时未收到活动且连接未断开时，界面明确标记为 `heartbeat_stale`；若连接断开，标记为 `observability_disconnected`（保留已有运行状态推测，禁止标记 `failed`）。

#### 4.2.3 `top_level_only` 审批冒泡守卫（对标 Hermes 权限边界）

当 Herdr 中的子 Agent 或受托终端触发需人工确认的高危动作（如敏感路径访问、越界命令、外部请求）时：
1. `lares-node` 截获或由 Hook 上报待批事件，经 `FleetHub` 冒泡至 Lares 顶级审批收件箱（Web `/inbox`、Desktop 胶囊、Mobile `ApprovalSheet`），渲染结构化风险摘要与关联 `run_ref`。
2. **强制不变量**：无论用户从哪一端点击批准，来自 Herdr / 子代理的审批请求**严格受限于 `top_level_only` 守卫**——仅可批准当次操作（`approve_once`）或限次凭证，**严禁**子代理或 Herdr 插件直接写入 Lares 的全局常驻白名单（Standing Grants）或提升 `RBAC` 角色权限。

#### 4.2.4 `NodeTerminalBridge` 与 `herdr 0.9.5` 线协议对齐

针对 §1.2 实证的 `node/internal/herdr/` 两处失配，桥接契约作如下明确修正规范：

1. **修正 `AttachHerdrPTY` 命令目标（`node/internal/herdr/attach_unix.go:153`）**：
   - 将当前不存在的 `herdr attach --pane <paneID>` 规范化修正为调用 `herdr agent attach <TARGET>`（当需要抢占控制权且经用户确认 `TakeoverConfirm` 时附带 `--takeover`）。
   - `<TARGET>` 优先取 `AgentSessionProjection.herdr_agent_target`（由 `herdr.sock` `pane.list` / `agent.list` 解析得到的有效 agent 名称或 pane 目标标识），避免把内部合成 `terminal_id` 原样传给不支持的 CLI 参数。
   - 测试规范要求以真实 `herdr` CLI 参数校验与协议夹具为准，不得仅靠伪造 Python 脚本掩盖子命令缺失。
2. **显式区分 `pane.resize`（分屏布局）与 `pty_mode=raw`（绝对窗口尺寸）**：
   - 承认 `herdr 0.9.5` `pane.resize` 仅支持相对方向调整（`--direction <left|right|up|down> --amount <FLOAT>`），不强行向其发送 `cols`/`rows`。
   - **绝对尺寸路径**：当 Web 端 `XtermTerminalView.tsx` 需要精确 `cols × rows`（触发真实 `SIGWINCH`、alt-screen、24-bit TrueColor、IME 与 SGR 1006 鼠标追踪）时，调度必须走 `pty_mode="raw"`（`executor.Native` 直连 `/dev/ptmx` 或 `AttachHerdrPTY` 自身挂载的 `openPTY()` 主从设备 `setPTYSize(master.Fd(), cols, rows)`）。
   - **布局路径**：对于 Herdr 工作区原生窗格的相对布局调整，若未来暴露给 Fleet 看板，须定义为显式布局原语 `terminal.layout_resize { direction, amount }`，不与 `terminal.resize { cols, rows }` 混用。

### 4.3 状态同步、失败对账与独立降级矩阵

#### 4.3.1 Outbox + Receipt 对账闭环（Unknown 永不归零、永不盲目重跑）

1. **Outbox 幂等派发与崩溃保护**：
   - Lares 对 Herdr / `lares-node` 的所有写入（启动终端、发送 Prompt、停止终端）必须先落盘 `assistant_outbox_effects`（含 `command_ref`、`payload_digest`、`fencing_token`）。
   - 服务端崩溃重启时，执行 `control.outbox.retireInterruptedEffects`（`server/src/main.ts:137-153`），将未结算的在途效果单向转为 `status = 'unknown'`、`queue_state = 'unknown'`，绝不自动重放（防止重复消费 Token 或重复执行破坏性命令）。
2. **重构 `HerdrReconcilePort`（淘汰 `hc` 标签依赖）**：
   - 进入 `unknown` 的 Run 只能通过显式只读对账（`ReceiptGate.reconcile()` -> `reconciling`）推进状态，**禁止盲目重试原命令**。
   - 新的对账证据链按以下优先级采集并落盘 `ReconcileEvidence`：
     1. 经 `FleetHub -> lares-node` 拉取实时只读 `session.snapshot` 与 `AgentSessionInfo`；
     2. 用 Lares DB 持久化记录的 `(run_ref, command_ref) <-> (machine_ref, pane_id, agent_session)` 映射关系（替代原 `labels.pa_run`）匹配目标面板；
     3. 结合 `node/internal/sessionlog` + `enrich`（`transcript.read` / `metrics.read`）增量核对对应 `AgentSessionInfo` 日志文件末尾 turn 序号与结束标志；
     4. 仅当权威快照 + 会话日志明确证实命令已完结时，判定为 `effect_confirmed`（推进为 `succeeded` 并补发 `ExecutionReceipt`）；明确证实进程未启动或无副作用时判定为 `no_effect_proven`（推进为 `failed`）；否则维持 `unknown`（`insufficient`）交由人工介入。

#### 4.3.2 双向独立降级路径（Independent Degradation Matrix）

| 故障 / 缺失场景 | 影响范围 | 降级行为与用户体验 | 严禁行为 |
|---|---|---|---|
| **场景 1：本机未安装 Herdr，或 `herdr.sock` 崩溃 / 未运行** | 仅影响 `herdr_terminal` 绑定型编码任务与 Herdr 工作区投影 | 1. Lares 控制面（`Bots`、`Teams`、`Inbox`、`Library`、`Automation`、`Connectors`）**100% 正常工作**，通用任务走 `bot_llm` / `acp` / `mcp`。<br>2. 若用户在 Fleet 发起裸终端或 CLI 会话，`lares-node` 的 `Hybrid` 执行器（`hybrid.go:25-60`）自动无感降级至 `Native` PTY（`/dev/ptmx` + `vt`）。<br>3. 已存在的 Herdr 关联 Run 若处于运行期，转为 `observability_disconnected` / `unknown`，待恢复后只读对账。 | 禁止阻塞 Lares 启动；禁止把 `herdr.sock` 断连直接判为任务 `failed` 并重跑命令。 |
| **场景 2：Lares 控制面离线、重启或网络中断** | 仅影响远端看板刷新、集中审批推送与记账上报 | 1. **Herdr 自主继续运行**：本地 `herdr.sock` 与已启动的 24 类 CLI Agent、Worktree、本地插件（`feishu-notify`、`pane-title`、`ovis`）完全不受影响。<br>2. `AgentSessionInfo`（会话 ID/路径）与磁盘 JSONL 实录持续保留在宿主本地。<br>3. Lares 恢复或 `NodeLink` 重连后，主动同步最新 `session.snapshot` 并补读增量 `transcript.read` / `metrics.read` 完成状态对齐。 | 禁止因 Lares 心跳超时而由 `lares-node` 擅自 `SIGKILL` 正在工作的 Herdr Agent 窗格。 |
| **场景 3：Web 浏览器不支持 Canvas2D 或 `@xterm/xterm` 加载异常** | 仅影响 Web `/fleet` 终端透传渲染视图 | `apps/web/src/pages/fleet/TerminalView.tsx` 自动通过 `supportsCanvas2D()` 检测与 `XtermErrorBoundary` 触发**栅格逃生口（Grid Escape Hatch）**，回退至纯 DOM `ScreenGroup` / `ScreenLine` ANSI 栅格渲染与受控快捷按键栏，保持会话可观测与基本交互。 | 禁止将 `@xterm/xterm` 泄漏到 `/fleet` 之外的页面，或移除栅格回退路径。 |
| **场景 4：远端 SSH 节点断联或 `lares-node` 版本不兼容** | 仅影响对应 `machine_ref` | `NodeLink`（`node-link.ts:64-68`）上报 `disconnected`（指数退避重连）或 `incompatible`，该节点关联的活跃 Run 标为 `unknown -> reconcile_required`；其他节点与控制面本地 Bot/Team 不受波及。 | 禁止跳过 `sshTargetProblem` 或 `StrictHostKeyChecking=yes` 强行直连。 |

---

## 5. `AGENTS.md` 硬性不变量与安全合规矩阵

本架构设计及后续所有演进实施必须严格遵守 `/Users/yeisme/workspace/lares/AGENTS.md` 规定的全部硬性红线：

| `AGENTS.md` 硬性不变量 | 本架构中的落实与边界检查 |
|---|---|
| **1. 禁止运行 `-race` 检测** | 所有针对 `node/`（含修复 `AttachHerdrPTY` 与 `Executor.Resize`）及 `desktop/` 的 Go 验证命令，严禁使用 `go test -race` 或任何竞态检测参数，统一使用 `CGO_ENABLED=0 go test ./...` 与 `go vet ./...`。配套技能文档（如 `herdr-worktree-parallel-delivery` 中示例）在 Lares 仓内执行时亦受此约束覆盖。 |
| **2. 禁止重型编辑器 / IDE / 状态壳（含定向豁免）** | Lares 与 Herdr 解耦后，Web 端代码/Diff 审阅保持只读视图（如 `GitDiffPane`）+ 一键拉起本地 VS Code/Cursor，严禁引入 Monaco、CodeMirror、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit。唯一例外仅限 `apps/web/src/pages/fleet/XtermTerminalView.tsx` 按需懒加载 `@xterm/xterm` 及其官方终端 addon（`addon-fit` / `addon-search` / `addon-web-links`），且必须保留 `TerminalView.tsx` 栅格逃生口，不得将 xterm 扩展至普通 Bot 对话页或资产编辑器。 |
| **3. `lares-node` 零监听端口** | 无论单机还是跨机桥接，`lares-node` 严格只通过 `serve --stdio` 的 stdin/stdout NDJSON（`lares.node.v1`，4 MiB 帧上限）与 `FleetHub` 通信，**禁止监听任何 TCP/UDP 或 Unix 端口**。节点隧道（`tunnel.{open,data,ack,close}`）目标默认仅限 `127.0.0.1` / `::1` 回环地址（`TargetAllowed`）。 |
| **4. 预览 Origin 隔离与敏感情境阻断** | Web 预览端口转发（`PreviewOriginManager`）使用隔离域策略，严禁向预览源暴露 Hub 主站 `pa_session` Cookie 或 `localStorage`；宿主机文件读取（`node/internal/fsx`）与桌面本地桥接（`desktop/localbridge.go`）在节点侧与宿主侧双层默认阻断 `.ssh/`、`.env*`、`*.pem`、`*.key` 等敏感路径及符号链接逃逸。 |
| **5. UI 样式与选择器门禁** | 后续按本架构改造 Web 界面（`FleetPage`、`BotsPage`、`Inbox`、`Library`、`Connectors`）时，不得新增裸 CSS 选择器、额外 `.css` 文件（`@xterm/xterm/css/xterm.css` 定向豁免导入除外）、硬编码 hex 颜色（全部通过 CSS 变量与 `packages/tokens/src/colors.ts` 读取）或原生 `<select>`，必须通过 `node scripts/check-ui-selectors.mjs`。 |
| **6. Fail-Closed 与未知不归零** | 非 `?mode=mock` 下所有连接器、Fleet 节点与 Herdr 状态探测严格 Fail-Closed，禁止静默回退假数据；崩溃或通信中断产生的 `unknown` 状态只能走 `ReceiptGate.reconcile()` 只读对账，严禁自动重跑原命令。 |
| **7. 集成证据落盘与分支门禁** | 后续按阶段实施本架构改造时，每次集成验收必须在owning project 的 `temp/integration-test-runs/<run-id>/` 生成脱敏证据包（含 `summary.json`、`command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/`），且 `summary.json` 须为 `status: passed`；提交受 `.githooks/pre-commit`（`scripts/check-staged.mjs` + `LARES_WRITE_SCOPE`）保护，禁止直推 `develop`。 |

---

## 6. 架构演进收口要点（面向 R2/R3 规划衔接）

为保证全仓规划文档之间语义一致，本架构确立以下 5 项不可逆收口边界（具体全仓清理与分期里程碑详见关联文档）：

1. **控制面收口**：`server/src/main.ts` 切换至 `FleetHerdrCoreClient`（持久化谱系与绑定关系），下线 `SocketHerdrCoreClient` 与独立 `HerdrWorkspaceSync` 直连轮询。
2. **节点协议修复**：修复 `node/internal/herdr/attach_unix.go:153` 为 `herdr agent attach <TARGET>`，并明确 `pane.resize`（方向比例）与 `pty_mode=raw`（绝对 `cols×rows`）的双路径分工。
3. **运行内核泛化**：`ReceiptGate` 引入 `ExecutionLease` + `VerificationStrategy`，使无 Git、无工作树的通用 Agent Run 获得与代码任务同等强度的一等回执保障。
4. **剧本与角色去研发化**：`TeamPlaybookStage` 与 `createTeamFromPlaybook` 移除强制 `herdr_template` 与 4 席位研发角色硬编码，将软件开发降级为可选能力标签（`host_worktree` + `herdr_terminal`）。
5. **双产品独立演进**：Lares 聚焦通用多用户 RBAC、Triage、DAG 团队协同、`/memory approval`、统一触发器、双向 `ChannelGateway`、Asset Hub 与成本账本；Herdr 聚焦 `0.9.5+` Protocol 22、多 Worktree 共享缓存钩子、24 种 CLI Harness、远程 SSH 机器与终端插件生态。
