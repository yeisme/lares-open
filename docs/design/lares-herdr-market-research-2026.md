status: draft
owner: agent/lares
updated: 2026-12-03
openspec: —

# Lares 与 Herdr 2026 实时市场调研与竞品对标分析

> **调研基准日**：`2026-12-03`（UTC+0 / UTC+8）。
> **文档定位**：本文为 `agent/lares` R1 阶段市场调研交付物，基于 `2026-12-03` 实时联网检索、本地 `/Users/yeisme/workspace/lares`（`develop@d3cc933`）代码库盘点，以及本机 `herdr 0.9.5`（`/Users/yeisme/.local/bin/herdr`，Protocol 22）实测证据编写。本文严格区分**已验证现状**与**目标设计输入**，严禁将未实现规划写成现状，并严格遵循 `/Users/yeisme/workspace/lares/AGENTS.md` 硬性不变量。

---

## 1. 执行摘要（Executive Summary）

通过对 **OpenClaw、Cindy、Hermes、Orca、T3（T3 Chat & T3 Code）、Claude Desktop、Linear、Raycast** 八大标杆产品的实时横向调研，2026 年 Agent 产品生态已分化出清晰的四类原型（Archetype A–D）：

1. **Archetype A — 编码工作树与 CLI Harness 编排器**：以 **Orca**（`stablyai/orca`）、**T3 Code**（`pingdotgg/t3code`）及 **Cindy**（`makecindy/cindy`）的本地 harness 调度层为代表。核心原语是 `git worktree` 隔离、共享依赖缓存（如 `orca.yaml`）、PTY 终端分屏、Inline Diff/PR 审查与实时预览标签页。
2. **Archetype B — 全渠道自主个人 Agent 网关**：以 **OpenClaw**（`openclaw/openclaw`）与 **Hermes Agent**（`NousResearch/hermes-agent`）为代表。核心原语是常驻网关守护进程、多渠道消息绑定（Channel Bindings）、`SKILL.md` 技能生态、跨会话持久化记忆、Cron/事件路由与命令行审批台账。
3. **Archetype C — 结构化协作图谱与 Agent 委派控制面**：以 **Linear**（Linear Agent / `AgentSessionEvent` / Triage / Loops）为代表。核心原语是收件箱分诊闸门（Triage Inbox）、将 Agent 建模为一等公民参与者（OAuth `actor`）、5 秒 ACK / 10 秒首条活动心跳 SLA 契约与人类最终问责制（Agent Interaction Guidelines）。
4. **Archetype D — 桌面交互工作区与全局悬浮命令栏**：以 **Claude Desktop**（Projects / Artifacts / Install as App / `.mcpb`）与 **Raycast**（Quick AI Bar / Raycast MCP Server / 交互式 MCP 表单）为代表。核心原语是分栏实时产物画布、零手写 JSON 的连接器打包安装、全局快捷键悬浮入口（`@` 上下文引用）与团队共享预设库。

**对 Lares 与 Herdr 的决定性结论**：

- **强耦合即灾难**：将宿主机高权限执行直接混入全渠道网关会导致灾难性 RCE 爆炸半径（如 OpenClaw 的宿主机暴露与 CVE 教训）；反之，将控制面强绑于 Git Worktree 与代码 CLI（如 Orca、T3 Code）则会把非研发的通用 Agent Team / Agent Bots 场景（运营、研究、幕僚、巡检、跨端协作）完全锁死。
- **双产品必须正交解耦、显式桥接**：
  - **Herdr（`0.9.5` 现状与目标）** 独立拥有 **Archetype A** 领域——终端多路复用、PTY 会话、Git Worktree 生命周期、`herdr machine` 远程连接与本地 CLI coding harness（`claude`/`codex`/`pi`/`opencode` 等 24 类）执行，开发者可脱离 Lares 独立使用。
  - **Lares（控制面与协作平台）** 独立拥有 **Archetype B + C + D** 领域——通用 Agent Team 与 Agent Bots 编排、多维治理与审批台账、Triage 收件箱、记忆与资产注册中心、连接器/MCP 网关、桌面/Web/Mobile 双入口交互体验，可在无 Herdr、无 Git 仓库的纯对话/MCP/SaaS 自动化场景下独立闭环运行。
  - **显式桥接**：Lares 仅通过 `ControlPlane -> FleetHub -> lares-node`（`lares.node.v1` stdio NDJSON，零监听端口）下的可选 `Herdr Adapter` 调用 Herdr，彻底消除 `server/src/main.ts` 直连 `herdr.sock` 的旁路与 `ReceiptGate` 对 `WorktreeLease` 的强制耦合。

---

## 2. 八大标杆产品深度调研（2026-12-03 实时核验）

> 下文所有联网核验时间均为 **`2026-12-03`**。部分 `search_web` 来源在索引摘要中返回 Google Grounding 跳转链接，文中同时标注经核验的官方标准域名与 GitHub 仓库坐标。

### 2.1 OpenClaw

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **OpenClaw**（原名 *Warelay*，曾短暂更名 *Clawdbot* / *Moltbot*，于 `2026-01-30` 正式定名 OpenClaw；由 Peter Steinberger 及开源社区维护） |
| **可核验 URL 与时间线** | 官网/文档：`https://openclaw.ai`；主仓库：`https://github.com/openclaw/openclaw`；技能市场：`https://clawhub.ai` / `https://github.com/openclaw/clawhub`（检索核验日：`2026-12-03`）。关键节点：`2025-11-24` 初版 *Warelay*；`2026-01-30` 更名 OpenClaw；`2026-08-30/31` 发布 2.0 / `v2026.8.1` 架构重构；采用日历版本如 `v2026.12.1`。 |
| **产品定位与目标用户** | 自托管、本地优先的个人 AI 助手与全渠道 Agent 网关（Omnichannel Agent Gateway），将大模型能力桥接至主流即时通讯工具、本地文件系统与个人工作流；面向技术向极客与主动式个人助理重度用户。 |

- **核心对象模型**：
  - **Agents / Bots**：单个 Gateway 进程内运行多隔离 Agent，各自拥有独立工作区文件（`SOUL.md`、`USER.md`、`HEARTBEAT.md`）、凭证目录 `agentDir` 与独立 SQLite 数据库（`openclaw-agent.sqlite`）。
  - **Teams / Threads & Bindings**：通过显式 **Bindings** 规则将不同渠道账号、节点或会话映射到目标 Agent；支持 Main Session 与隔离后台会话。
  - **Workspaces / Worktrees**：以独立目录工作区（Workspace folder）承载角色人格与记忆，**不依赖 Git Worktree**。
  - **Connectors / MCP & Channels**：原生覆盖 WhatsApp、Telegram、Slack、Discord、Signal、iMessage、Matrix、Microsoft Teams、Google Chat；内置基础工具（`web_search`、`web_fetch`、`read`/`write`、`exec`）并接入 **ClawHub** `SKILL.md` 技能包。
  - **Memory**：Markdown 状态文件（`SOUL.md`/`USER.md`/`HEARTBEAT.md`）+ SQLite 会话历史。
  - **Approvals**：**Exec Approvals** 常驻授权台账（`Settings -> Approvals` 与 CLI `openclaw approvals grants list/resolve/revoke`），受 Security Mode（`deny` / `allowlist` / `full`）与 Ask Mode（`off` / `on-miss` / `always`）控制；命令审批前绑定真实可执行路径（real-path），对可写可执行文件额外绑定内容哈希以防 TOCTOU（Time-of-Check to Time-of-Use）篡改；后台自动化触发的审批仅定向投递至显式声明 `operator.approvals` 能力的控制端（Control UI / 原生 App），刻意不向聊天群推送以防刷屏死循环。
  - **Triggers / Cron**：持久化在 Gateway 共享 SQLite 状态库中的原生 Cron 任务，重启不丢失；支持注入 Main Session 系统事件或隔离后台运行；增删改需 `operator.admin` RPC 作用域（`operator.read` / `operator.write` / `operator.admin` / `operator.approvals`）。
  - **Execution Host**：默认直接在 Gateway 宿主机执行，或分发至配对伴侣节点（如 `openclaw/openclaw-windows-node`），Gateway 默认监听 `18789` 端口（HTTP + WebSocket，提供 `/v1/chat/completions` 与 Control UI SPA）。

- **关键 UX 模式**：
  - **Control UI（`:18789`）独立加载与错误隔离**：每个 Binding 面板拥有独立 loading/error 状态，单个配置读取超时不会锁死整页设备或渠道清单。
  - **Canvas Mode**：提供带访问控制层的多步/多 Agent 协作画布。
  - **常驻授权台账（Standing-Grant Ledger）**：逐行展示已授权命令、绑定作用域、调用次数、过期时间与一键 *Revoke*。

- **核心优势**：全渠道消息触达能力极强；Channel-to-Agent Binding 抽象清晰；Exec Approvals 台账与 TOCTOU 路径/哈希校验工程严谨；自动化审批定向投递防骚扰；ClawHub 技能生态庞大。
- **短板、安全风险与架构缺口**：
  - **宿主机爆炸半径过大**：`18789` 监听端口暴露面大（曾引发 *ClawBleed* 等安全争议及明文配置风险），Microsoft Defender 官方指南建议将其放入 Docker/VM 隔离。
  - **记忆投毒与供应链风险**：外部渠道输入可能通过间接提示注入污染持久化的 `HEARTBEAT.md`；ClawHub 社区技能曾出现绕过静态扫描的信息窃取恶意载荷。
  - **缺少执行宿主边界**：控制面、渠道网关与本地高权限执行混在单一网关进程中，缺乏类似 `lares-node` 的零监听端口通信隔离。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：吸收 **Channel Bindings**（渠道/账号到 Bot/Team 的显式映射）、**Exec Approvals 常驻授权台账**（带有效期、使用次数、TOCTOU 路径绑定与一键吊销）、**按 Binding 独立隔离的加载/错误态**，以及**后台自动化审批仅投递至控制端审批收件箱**的防骚扰设计；同时借助 Lares 已有的 `lares-node` stdio 零端口不变量规避 OpenClaw 的端口暴露隐患。
  - **对 Herdr**：证明本地高权限终端/命令执行层必须与外部 IM 渠道/非可信记忆摄入层严格隔离。

---

### 2.2 Cindy

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Cindy**（`makecindy/cindy`，Slogan：*"Consider it done"* / *"想到，就能做到"*），开源（客户端代码 Apache-2.0）跨端 AI Agent 工作区。 |
| **可核验 URL 与时间线** | GitHub 仓库：`https://github.com/makecindy/cindy`（检索核验日：`2026-12-03`）。关键节点：仓库创建于 `2026-07-22`；2026 年下半年高频迭代（如 10 月下旬 `v0.1.121` 等周更桌面与移动端构建）。 |
| **产品定位与目标用户** | 强调“开箱即用（works out of the box）”的跨设备（Electron 桌面端 + Expo/React Native 移动端）个人与技术 Agent 客户端，让用户随时随地通过手机或电脑统一调度多个本地 Agent Harness 处理文件、浏览器与 App 任务。 |

- **核心对象模型**：
  - **Agents / Harnesses**：跨 Harness 无缝接力，统一包装 **Claude Code**、**Codex** 与 **Pi**（`pi.dev`），允许在同一任务中途切换底层 Harness 或模型而不丢失上下文。
  - **Teams / Threads**：主控 Lead Agent 可并行拉起多个 Worker Agent 与独立 Reviewer 围绕同一目标协作。
  - **Workspaces / Worktrees**：以本地 Electron 宿主上的项目文件夹与已登录桌面应用为核心工作区，未强绑定 Git Worktree。
  - **Connectors / MCP**：支持 MCP 集成与 `SkillHub` / Agent Skills（`SKILL.md`），并支持与 Telegram 等外部 IM 钩子联动。
  - **Memory**：自定义 Companion 角色配置与跨会话持久化工作区记忆。
  - **Approvals**：通过 WebRTC / 中继推送远程授权卡片至移动端（文件访问、高危命令、第三方 IM 外发），移动端一键批准或拒绝，并在等待期间展示 `"still working"` 活性状态指示。
  - **Triggers / Cron**：支持定时后台 Routines（如每日分诊与简报汇总）。
  - **Execution Host**：本地 Electron 桌面机器直接操纵本地文件、浏览器会话与已登录桌面应用，Expo 移动端充当远程指令中心。

- **关键 UX 模式**：
  - **移动端远程指挥中心（Mobile Remote Command Center）**：首页直显实时连接状态、各供应商配额可见性、语音/文字派单、弱网断点文件传输连续性及单手点按审批卡。
  - **任务中无感切换 Harness（Seamless Harness Switcher）**：切换 Claude Code / Codex / Pi 时保持对话历史与工作区引用不断裂。

- **核心优势**：桌面 + 移动端远程审批与弱网文件传输体验在同类开源产品中最流畅；不锁死单一编码 CLI 的多 Harness 抽象；面向大众的高亲和力产品叙事。
- **短板、安全风险与架构缺口**：
  - 项目处于早期（`v0.1.x`），缺乏企业/团队级多用户 RBAC 权限体系。
  - 缺少形式化的运行回执与断连对账机制（如 Lares `RunKernel` 的 `unknown -> reconcile` 契约）以及并发文件修改时的 Worktree 租约隔离。
  - Electron 桌面壳体偏重，相比原生宿主（如 Lares MyGo `desktop/`）内存与打包体积开销更大。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：直接验证了 `apps/mobile/` 与 `apps/mobile-native/` 从“纯 props 原型组件”升级为**真实移动远程指挥中心**的价值——单手审批卡、供应商配额与在线状态可见性、`"still working"` 活性脉冲、语音派单与 BYOA/Harness 会话中热切换。
  - **对 Herdr**：再次印证多 CLI Harness（Claude Code / Codex / Pi）需要稳定的底层适配器抽象，使控制面无需重复实现终端管道逻辑。

---

### 2.3 Hermes（Hermes Agent）

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Hermes Agent**（`NousResearch/hermes-agent`），由 **Nous Research** 研发的开源自主自进化 Agent 框架。 |
| **可核验 URL 与时间线** | GitHub 仓库：`https://github.com/NousResearch/hermes-agent`；官网与文档：`https://nousresearch.com`、`https://hermes-agent.org`（检索核验日：`2026-12-03`）。关键节点：`2026-02-25` 首次公开发布于 GitHub，2026 年全年持续演进。 |
| **产品定位与目标用户** | 可部署在本地机器、VPS 或云主机上的持久化、自我改进型自主 Agent 框架；主要服务服务端/CLI 运维者、研究员与技术个人用户。 |

- **核心对象模型**：
  - **Agents / Subagents**：通过 `delegate_task` 派发子 Agent，严格采用**干净上下文隔离**——仅传递显式的 `goal` + `context` 契约，绝不向子 Agent 泄漏父会话原始历史；叶节点子 Agent 被结构性禁止递归调用 `delegate_task`、`clarify` 或 `cronjob_manage`。
  - **Teams / Threads**：围绕单主控网关 + 受控子 Agent 树运作，支持 CLI、React/Ink TUI（`hermes --tui` 走 Python JSON-RPC `tui_gateway`）以及 Telegram、Discord、Slack、WhatsApp、Signal（含语音备忘录转写）。
  - **Workspaces / Worktrees**：绑定本地/VPS 工作目录，非 Git-worktree 中心化设计。
  - **Connectors / MCP & Skills**：遵循 `agentskills.io` 标准的程序化技能自学习闭环——Agent 在攻克复杂任务后自动撰写/精炼可复用 `SKILL.md`，通过 `hermes plugins install` 管理；兼容主流大模型提供商。
  - **Memory**：Agent 自主维护 `$HERMES_HOME/memories/` 下的 `MEMORY.md` 与 `USER.md` 并注入系统提示缓存，结合全量会话全文检索、外部可插拔记忆（如 Honcho），以及核心安全特性 **`/memory approval on|off` 写入审批门禁**。
  - **Approvals**：交互式代码/命令执行审批（`execute_code`）；子 Agent 的高危审批向上**冒泡（Approval Bubbling）**至父会话/TUI；具备 **`top_level_only` 越权防护**，禁止子 Agent 永久修改全局 `"Always"` 白名单。
  - **Triggers / Cron**：内置 `cronjob_manage` 工具，支持自然语言或标准 Cron 表达式，并提供**全 Agent 模式**、**零 LLM 消耗的纯脚本模式（`"no-agent"`）**及 Webhook 事件触发。
  - **Execution Host**：常驻 Gateway（`hermes gateway ensure`），CLI 仅作为本地 WebSocket 客户端挂载——关闭 SSH 或终端窗口不会杀死后台运行中的任务。

- **关键 UX 模式**：
  - **React/Ink TUI（`tui_gateway`）**：粘性输入栏、OSC-52 剪贴板实时流式输出、单轮耗时计时器、Git 分支状态条，以及模型选择、会话切换、澄清卡片与子 Agent 派发可观测浮层。
  - **零历史泄漏委派与结构化护栏**：以系统机制而非 Prompt 口头约定限制子 Agent 递归与永久授权提权。

- **核心优势**：在子 Agent 上下文隔离、审批冒泡与 `top_level_only` 护栏、记忆写入审批闸门（`/memory approval`）、断连不中断的网关持久化以及零 LLM 成本脚本 Cron 方面展现出极高的工程成熟度。
- **短板、安全风险与架构缺口**：
  - 交互形态重度偏向 CLI/TUI 与聊天机器人，缺乏可视化 Team/Org 治理面板、结构化多模态资产库（Asset Hub）以及面向非技术用户的连接器引导体验。
  - 多子 Agent 并行修改本地文件时默认缺少类似 Worktree 的文件级隔离。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：`Lares` 的多 Bot 协同与记忆系统应直接吸收 Hermes 四大机制——① **`/memory approval` 写入门禁**（防记忆静默污染）；② **叶节点能力降权**（禁止底层 Worker 无限派生子团队或篡改定时任务）；③ **审批冒泡 + `top_level_only` 常驻授权保护**；④ **零 LLM 确定性脚本模式（Zero-LLM Routine Mode）**，大幅降低高频巡检与数据采集 Routines 的 Token 燃烧。
  - **对 Herdr**：Gateway 与执行会话彻底解耦（客户端关闭不断流）已在 `herdr 0.9.5` 架构中得到同向印证。

---

### 2.4 Orca

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Orca**（`stablyai/orca`），由 **Stably AI**（创始人 Jinjing Liang 与 Neil Parker）开源（MIT 协议）的 **Agent Development Environment（ADE）**。 |
| **可核验 URL 与时间线** | GitHub 仓库：`https://github.com/stablyai/orca`（检索核验日：`2026-12-03`）。关键节点：公开仓库首个提交于 `2026-03-17`，2026 年保持高频迭代（周级/日级更新）。 |
| **产品定位与目标用户** | 面向软件工程师的多 Agent 编码工作区与终端/Worktree 编排器，用于在本地或远程虚拟机上并行驱动整支 CLI 编码 Agent 舰队（Claude Code、Codex、OpenCode、Grok、Agy、Pi）。 |

- **核心对象模型**：
  - **Agents / Coordinator-Worker**：以 Coordinator 主 Agent 向多个隔离 Worktree 中的 Worker Agent 扇出（Fan-out）子任务，支持多路竞速对比产出并择优合并。
  - **Teams / Threads**：以“任务-工作树-终端标签组”为单元组织，不存在独立于代码仓库之外的组织架构或非研发部门模型。
  - **Workspaces / Worktrees**：核心原语。每个任务自动派生独立 `git worktree` 与分支，并通过仓库根目录 `orca.yaml` 声明共享目录（如 `node_modules`、`.cache`）及 Worktree 创建/校验/清理生命周期钩子；支持人类与 Coordinator 通过 `orca worktree create` 编程式调度。
  - **Connectors / MCP**：深度集成 Linear、Jira 与 GitHub（把 Issue/Ticket 直接转化为 Worktree 任务提示词，内嵌 Diff 审阅与一键推 PR）。
  - **Memory / Approvals / Triggers**：围绕代码仓上下文、Diff 审批与人工 Merge 门禁展开，不提供独立知识记忆库或通用定时自动化中心。
  - **Execution Host**：WebGL / Ghostty 级别高性能终端分屏、内置浏览器预览标签页（含前端缺陷抓包“Design Mode”）、SSH 远程 Worktree / 云 VM，以及 iOS/Android 移动端伴侣。

- **关键 UX 模式**：
  - **任务 = Worktree + Terminal + Diff + Browser Preview 四位一体捆绑**：单任务面板内完成编码、服务预览与代码评审闭环。
  - **多路扇出对比（Fan-Out & Compare）**：多个 CLI Agent 并行解同一需求，并排 Diff 择优合并。

- **核心优势**：`orca.yaml` 共享依赖目录与生命周期钩子设计零仪式感；将 Worktree、终端、预览与 PR 流程无缝融合；纯 BYO 订阅模式（Zero token markup）。
- **短板、安全风险与架构缺口**：
  - 极度研发/IDE 中心化（强假定用户精通 Git Worktree 与终端 CLI）；多路并行扇出极易导致 Token 与 API 限流配额雪崩。
  - 缺少跨部门非研发 Bot 治理、通用记忆/资产注册中心、复杂连接器鉴权健康矩阵与预算熔断控制面。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Herdr**：Orca 是 **Herdr 核心域的头号对标标杆**——Worktree 生命周期（`create`/`validate`/`cleanup`）、声明式共享缓存配置（类似 `orca.yaml`）、PTY 与预览捆绑以及 Coordinator CLI 操控能力都应由 Herdr 独立做深做透。
  - **对 Lares**：反向证明 **Lares 绝对不应演变为另一个编码 IDE/Worktree 管理器**；当前 `server/src/runtime/worktree.ts`、`assistant_worktree_leases`、`ReceiptGate` 强要求 `local_dir` 与 `TEAM_PLAYBOOKS` 硬编码 `pa-implementer`/`pa-reviewer` 的做法，正是把 Orca 专属职责错放进了通用控制面。

---

### 2.5 T3（T3 Chat & T3 Code）

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **T3 Chat** 与 **T3 Code**（`pingdotgg/t3code`），由 **Ping Labs / T3 Tools**（创始人 Theo Browne / *t3dotgg*）推出。 |
| **可核验 URL 与时间线** | T3 Chat：`https://t3.chat`；T3 Code：`https://github.com/pingdotgg/t3code` / `https://t3.codes`（检索核验日：`2026-12-03`）。关键节点：T3 Chat 于 2025–2026 首年突破七位数 ARR；T3 Code 于 `2026-03` 以 MIT 协议开源发布，覆盖桌面端（macOS/Windows/Linux）、Web（`app.t3.codes`）与 iOS/Android。 |
| **产品定位与目标用户** | 双产品矩阵：**T3 Chat** 定位极速、低价的多模型个人/专业消费者聊天客户端（$8/月 Pro、$50/月 Premier 及 BYOK）；**T3 Code** 定位开发者本机 CLI 编码 Agent（Claude Code、Codex、Cursor、OpenCode、Grok Build、Google Antigravity）的轻量“Agent Harness 控制面 GUI”。 |

- **核心对象模型**：
  - **Agents / Bots & Threads**：T3 Chat 为单人多模型会话线程，支持线程中途无缝切换供应商与模型；T3 Code 将每个 Thread 绑定至本机已安装的 CLI Harness（零 Token 加价）。
  - **Workspaces / Worktrees**：T3 Code 支持为线程派生独立 `git worktree`/分支，并在线程内完成 Diff 审查、Commit、Push 与 PR 创建。
  - **Connectors / MCP & Memory**：T3 Chat 提供网页搜索、文件附件、临时会话与 IndexedDB 本地优先缓存 + Cloudflare 边缘同步；两者均无重型团队连接器治理台或企业记忆库。
  - **Approvals & Quotas**：T3 Chat 采用极简清晰的**双层配额桶（Two-Tier Metered Buckets）**（4 小时自动回充基础桶 + 月度突发桶）；T3 Code 移动端提供设备配对审批与远程线程提示词下发。
  - **Triggers / Cron**：无自主后台 Cron/事件触发器。
  - **Execution Host**：T3 Code 通过 **T3 Connect** 托管安全隧道（及 Tailscale/局域网直连）将桌面端执行宿主桥接至 Web 与 iOS/Android App。

- **关键 UX 模式**：
  - **极简统一输入栏（Unified Composer）**：无冗余 IDE 边框与复杂表单，线程内零延迟切换模型/Harness、挂载附件与指派子任务。
  - **IndexedDB 本地优先极速体验**：视图与线程切换几乎零感知延迟。
  - **T3 Connect 设备审批与远程监控**：手机端即时确认设备接入并查看/追加提示词。

- **核心优势**：清晰划清“控制界面（Harness Control Surface）”与“底层订阅运行时（Agent Runtime）”边界；极致响应速度与低噪输入体验；透明直观的配额桶展示。
- **短板、安全风险与架构缺口**：
  - T3 Chat 纯属单人对话工具，无持久化 Agent Team、无后台调度、无 MCP/连接器治理与审批账本。
  - T3 Code 严格局限为开发者 CLI 外壳，无法支撑通用企业/个人团队的跨系统工作流与资产协作。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：为 R2 输入栏重构（`PromptComposer` / `ThreadComposer` / `CenteredAgentBar`）树立了“克制且极速”的 UX 标杆——保留清晰的模型/运行时直切与附件挂载，清理重复的 `EngineModelConfigPopover` 与 `RuntimeModelPicker` 双选择器冲突；同时借鉴其双层配额桶的直观可视化表达。
  - **对 Herdr**：T3 Code 的“线程-Worktree-Diff-远程连接”模型进一步确认 Herdr 应负责线程级 Worktree 与 PTY Harness 挂载，而 Lares 在其上层提供 Team/Bot 治理。

---

### 2.6 Claude Desktop

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Claude Desktop**（集成 **Claude Cowork**、**MCP**、**Desktop Extensions `.mcpb`**、**Projects**、**Artifacts**、**Install as App**），由 **Anthropic** 出品。 |
| **可核验 URL 与时间线** | 官网：`https://claude.ai` / `https://claude.com` / `https://www.anthropic.com`（检索核验日：`2026-12-03`）。关键节点：`2024-11-25` 开源 MCP；`2025-06-26` 发布 Desktop Extensions（`.dxt` 后演进为 `.mcpb`）；`2026-01-12` 发布 Claude Cowork（macOS 预览），`2026-04-09` GA（macOS/Windows），`2026-09` 并入核心 Claude；`2026-07` 推出 Linux Beta；`2026-11-24` 发布 **Install as App**（`v6.28899.0`）；`2026-11` 上线 Stable/Latest 双更新通道。 |
| **产品定位与目标用户** | 通用型知识工作者、消费级用户与开发者的桌面 AI 工作区，连接对话智能、本地文件夹、可交互产物与企业 SaaS 连接器。 |

- **核心对象模型**：
  - **Projects**：持久化上下文容器，聚拢自定义指令、参考资料、定向记忆与后台并行 Coordinator 会话。
  - **Artifacts & Installed Apps**：右侧独立分栏的实时交互产物（React 应用、看板、文档、图表）；可内嵌 Claude 能力（复用用户配额）并拉取实时 MCP 数据；自 `2026-11-24` 起支持 **Install as App**，一键打包为带独立窗口、Dock/任务栏图标、原生 OS 通知与动态热更新的桌面应用，并按应用声明颗粒度权限层级。
  - **Connectors / MCP & `.mcpb`**：以可视化一键安装 `.mcpb`（MCP Bundle）彻底取代手写 `claude_desktop_config.json`；远端 SaaS 连接器直接继承用户 OAuth 权限，并支持 **Interactive Connectors**（在对话流内直接渲染 Figma/Asana 交互 UI）。
  - **Cowork（已统一）**：原生支持本地目录多步读写巡检、定时任务（Scheduled tasks）与自主知识处理，已融入标准对话与 Projects。

- **关键 UX 模式**：
  - **分栏输入与产物画布（Split-Pane Composer + Artifact Canvas）**：左侧保持专注对话流，右侧沉淀版本化的可预览/可安装产物。
  - **零 JSON 配置的连接器体验与按会话开关**：可视化 OAuth 授权提示与单会话级连接器颗粒度启停。

- **核心优势**：业界黄金标准的 **Artifacts 分栏与应用化交付**体验；**`.mcpb` 一键打包**极大降低非技术用户接入本地 MCP 的门槛；非研发知识工作（Cowork）无缝化。
- **短板、安全风险与架构缺口**：
  - 单一模型厂商锁定（仅限 Anthropic 模型）。
  - 多 Agent 团队组织能力薄弱（Projects 内并行线程缺少显式岗位分工、预算配额、审批交接流水线或跨机节点调度）。
  - 缺少多机 Fleet 托管与终端/Worktree 隔离执行能力。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：直接指导 **`apps/web/src/pages/library/` 与 `PromptApp` 资产体系升级**——将零散的 `PromptAppItem`、蓝图与产物收敛为具备**显式权限等级、版本演化与跨会话复用**的资产中心；同时在连接器中心引入**零手写 JSON 的向导式配置**与输入栏内可见的连接器授权状态。

---

### 2.7 Linear

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Linear**（涵盖 **Linear for Agents**、**Triage Intelligence**、**Linear Asks**、**Loops**、**Linear MCP Server**），由 **Linear Orbit, Inc.** 研发。 |
| **可核验 URL 与时间线** | 官网/文档/更新日志：`https://linear.app`（检索核验日：`2026-12-03`）。关键节点：`2025-09` 发布 Triage Intelligence 自动应用；`2026-03-24` 开启 Linear Agent 公测；2026 年中后期陆续推出云端 Coding Sessions、Browser Testing 与 Loops 定时/事件自动化。 |
| **产品定位与目标用户** | 高度观点化（Opinionated）的产品与软件研发协作工作图谱（Work-Graph）平台，将外部与内部 AI Agent 纳为具备明确职责边界的**一等公民工作区协作者**。 |

- **核心对象模型**：
  - **Planning Hierarchy**：`Initiatives` -> `Projects`（健康度：`On track / At risk / Off track`）-> `Cycles`（1–8 周时间盒）-> `Issues`（单人主责原子工作项）。
  - **Triage & Linear Asks**：团队专属 **Triage 收件箱**（Accept / Decline / Snooze / Duplicate）严密隔离外部自动化/表单/Slack/邮件涌入的噪声，经 Triage Intelligence 规则路由与去重后才进入正式执行队列。
  - **Agents as First-Class `actor`**：外部 Agent（Cursor、Devin、GitHub Copilot、Claude Code 及自建 Agent）拥有真实档案、可被指派 Issue 或在评论中 `@提及`，通过标准化的 **`AgentSessionEvent` Webhook** 驱动。
  - **协议与心跳 SLA**：`Action.created` 推送标准化 `promptContext` 与工作区指南；外部 Agent 必须在 **5 秒内 ACK**，并在 **10 秒内回传首条活动状态或外部链接**，超时即被系统标记为无响应。
  - **Loops & Skills**：支持定时/Webhook/Slack/GitHub 触发的循环自动化（按预付 AI Credits 计费），并将高频对话流固化为团队 **Skills**；官方 **Linear MCP Server** 允许外部客户端查询、创建与分诊工作项。

- **关键 UX 模式**：
  - **全局命令栏（`Cmd/Ctrl + J`）与原位 `@Agent` 委派**：Agent 寄生在原生 Issue/评论/状态流中，而非被关在孤立聊天气泡里。
  - **Agent Interaction Guidelines（AIG 四项铁律）**：① 强制表明 Agent 身份；② 栖居原生原语（清单、状态、`externalUrls` PR 链接）；③ 透明实时态（如 `"analyzing logs"`、`"running browser tests"`）；④ 人类可随时接管与**人类独占最终问责与合并权**。

- **核心优势**：行业最成熟的**异步委派协议与 SLA 契约（5s ACK / 10s 活跃状态）**；保护主力队列不被触发器噪声淹没的 **Triage 收件箱纪律**；清晰的 AIG 人机协作边界。
- **短板、安全风险与架构缺口**：
  - 领域高度绑定软件研发 Issue 追踪，对非研发个人助理、行政/运营/内容团队显得过重。
  - 云端 Coding Sessions 运行在 Linear 托管容器，无法统一纳管用户自有本机多机硬件、本地私有文件桥与异构边缘节点。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：① 将目前分裂的 `OmnichannelInbox`、`InboxView` 与 `NeedsYouStrip` 收敛为具备 **Linear Triage 纪律**的统一收件箱（未经分诊的触发事件不得污染正式 `Goal`/`Run` 队列）；② 为 BYOA 外部 Agent 与跨 runtime 委派引入 **5s ACK / 10s 心跳 SLA 与 `unknown -> reconcile` 对账**；③ 将 Bot 强化为可被 `@提及`、可追踪结构化交付物链接的透明 `actor`。
  - **对 Herdr**：当 Linear 类工作图谱需要落到用户自有本机或远程主机执行时，Herdr + `lares-node` 正是补齐“自有算力执行宿主”的关键层。

---

### 2.8 Raycast

| 维度 | 核验事实 |
|---|---|
| **精确身份与厂商/仓库** | **Raycast**（涵盖 **Raycast AI**、**Quick AI / Floating Bar**、**AI Commands**、**Raycast Notes**、**Extensions**、**Quicklinks**、**Raycast Teams**、**Raycast MCP**），由 **Raycast Technologies** 研发。 |
| **可核验 URL 与时间线** | 官网/更新日志：`https://raycast.com`（检索核验日：`2026-12-03`）。关键节点：`2025-05-08` 发布 `v1.98.0`（原生本地 stdio MCP 客户端、`@mcp` 提及与 Registry）；2025–2026 扩展至 **Raycast for Windows** 与 **Raycast for iOS**（自定义键盘、Notes、Quicklinks、AI Credits）；`2026-11-18` 发布 **`v2.13`**（推出 **Raycast MCP Server**、输入栏交互式 MCP 表单收集与 Browser Use，并简化 `mcp-config.json` 与本地工具协同）。 |
| **产品定位与目标用户** | 键盘优先的跨平台（macOS、Windows、iOS）桌面启动器、个人/团队效率中枢与零跳转悬浮 AI 命令条。 |

- **核心对象模型**：
  - **Quick AI / Floating Bar & AI Chat**：全局热键唤起悬浮框，支持多模型/BYOK/Ollama 本地模型，并支持屏幕感知（Screen Awareness）、剪贴板、PDF 与当前浏览器标签页上下文抓取。
  - **AI Commands / Presets & Extensions**：单键触发的可复用 Prompt 模板与多步指令，支持 Agent 反向列举/创建 AI Commands；配合社区/团队私有 Extensions、参数化 Quicklinks 与 Snippets。
  - **Raycast Notes**：跨 macOS/Windows/iOS 同步的悬浮 Markdown 便签，支持 `⌘+J` 一键送入 AI。
  - **双向 MCP 角色（Client + `v2.13` Server）**：① 作为 **MCP Client** 在输入栏支持 `@mcp` 调用，并在工具缺少必填参数或需确认时直接在输入栏内渲染**交互式 MCP Elicitation 表单**；② 作为 **Raycast MCP Server** 通过 `Settings -> MCP -> Raycast MCP Server` 按扩展粒度勾选暴露剪贴板、Snippets、Quicklinks、浏览器标签、Focus 与 Notes 给外部 Agent。
  - **Raycast Teams**：团队共享 Commands、Snippets、Quicklinks、私有扩展与集中式 AI 安全/API 策略管控。

- **关键 UX 模式**：
  - **悬浮输入栏 + `@` 语义组合**：无需离开当前应用即可完成 `@mcp`、`@browser-tab`、剪贴板拼接与发问。
  - **输入栏内结构化表单引导（Interactive MCP Composer Forms）**：工具参数缺失时不报错、不逼用户在自然语言里反复追问，而是原位弹出结构化表单收集参数。
  - **显式 MCP 故障诊断视图**：设置面板清晰展示连接报错详情与逐扩展共享开关。

- **核心优势**：全球标杆级的**悬浮命令栏人体工学**与 `@` 上下文提及体验；输入栏内交互式表单补全；极低摩擦的团队资产（Commands/Presets）分发；清晰的 MCP 故障诊断与双向控制。
- **短板、安全风险与架构缺口**：
  - 定位为即时效率工具而非长程自主编排器：无多 Bot 组织与长程 Run 状态机、无多角色协同与审查 DAG、无异构工作树或后台审批台账。

- **对 Lares 与 Herdr 的架构启示**：
  - **对 Lares**：① 直接为 R2 的 **`CenteredAgentBar` 与桌面端 360×64 胶囊（`desktop/capsule.go`）** 提供设计蓝图——轻量全局悬浮条必须复用共享的 `@` 提及引擎、Slash 命令表与内嵌表单交互，决不能保留目前 `CenteredAgentBar.tsx` 退化的裸 `<textarea>`；② 借鉴 Raycast `Settings -> MCP` 的**显式错误诊断与状态暴露**设计，指导 R2 `packages/api-mocks/` 与 `ConnectorsPage.tsx` 的 Fail-Closed 错误恢复卡片；③ 借鉴 **Raycast Teams** 的共享指令/预设分发模式丰富 `pages/library/` 的资产共享语义。

---

## 3. 多维竞品对比矩阵（8 大竞品 × Lares 现状/目标 × Herdr 现状/目标）

下表覆盖全部 **8 个对标产品**、**Lares（`develop@d3cc933` 现状 vs R1–R3 目标）** 以及 **Herdr（`0.9.5` 现状 vs 目标）**，围绕 10 个核心维度进行逐项对照。

> **Lares 现状基线核验**：Control Plane（`server/` Bun + PGlite/Postgres + Drizzle ~57 表）、`node/`（Go `lares-node` stdio NDJSON 零端口）、`desktop/`（MyGo v0.6.3 宿主 + 胶囊）、`apps/web`（React 19 + Vite + Tailwind v4）、`apps/mobile`（独立测试库）。
> **Herdr 现状基线核验**：`/Users/yeisme/.local/bin/herdr`（`herdr 0.9.5`，Protocol 22，`~/.config/herdr/herdr.sock`，95+ RPC 方法，支持 24 种 agent 启停，已安装 `pi`/`claude`/`codex`/`opencode`/`cursor`/`antigravity-cli` hook，插件 `devswha.ovis`/`yeisme.feishu-notify`/`yeisme.pane-title`）。

### 3.1 矩阵 A：定位、对象模型、Team/Bot 治理、连接器与记忆资产

| 产品 / 系统 | 产品定位（Positioning） | 核心对象模型（Object Model） | Team / Bot 治理与编排（Governance） | 连接器与 MCP（Connectors / MCP） | 记忆与资产中心（Memory & Asset Hub） |
|---|---|---|---|---|---|
| **OpenClaw** | 自托管全渠道个人 AI 网关 | Gateway(`:18789`), Isolated Agents, Channel Bindings, Cron, Canvas | 单网关多 Agent 路由绑定；缺少多角色组织/预算编排 | 9+ 即时通讯渠道 + 内置工具 + ClawHub(`SKILL.md`)；按 Binding 隔离加载/错误态 | `SOUL.md`/`USER.md`/`HEARTBEAT.md` + SQLite；社区技能存在投毒风险 |
| **Cindy** | 跨端开箱即用多 Harness 助手 | Companions, Harnesses(Claude/Codex/Pi), Parallel Workers, Routines | Lead 协调并行 Worker 与 Reviewer；无企业级 RBAC | MCP + `SkillHub`(`SKILL.md`) + Telegram 钩子 | 角色记忆与跨会话工作区上下文；无版本化团队资产库 |
| **Hermes** | 持久化自进化自主 Agent 框架 | Gateway(`tui_gateway`), `delegate_task` Subagents, `cronjob_manage` | 严格子 Agent 契约（`goal`+`context`），叶节点禁递归 | `agentskills.io` 自生成 `SKILL.md` + 多 IM 网关与语音转写 | `MEMORY.md`/`USER.md` + Honcho + `/memory approval` 写入门禁 |
| **Orca** | 开发者多 Agent 编码工作区（ADE） | Worktree(`orca.yaml`), Coordinator/Worker, Terminal, Preview Tab | Coordinator 扇出并行编码竞速与 Diff 合并；纯研发向 | Linear / Jira / GitHub Ticket 直转 Worktree + CLI 舰队 | 代码与 Diff/PR 为中心；无通用知识/资产/记忆中心 |
| **T3** | 消费级多模型聊天 + 开发者 Harness GUI | T3 Chat 线程 + 配额桶；T3 Code 线程 + 本地 CLI Harness + T3 Connect | 纯单人控制面；无多 Bot 团队协作与审批治理 | 多模型/BYOK + 本机 CLI 工具（零加价） | IndexedDB 本地优先缓存；无跨团队共享资产注册表 |
| **Claude Desktop** | 通用知识工作与开发桌面工作区 | Projects, Artifacts, Installed Apps, Cowork, `.mcpb` | Project 内并行后台线程；缺少明确岗位/预算/交接治理 | `.mcpb` 一键安装包 + OAuth 继承 SaaS 连接器 + 交互式连接器 | Project 文件/指令/记忆 + 分栏 Artifacts + 独立安装 App |
| **Linear** | 观点化工作图谱与 Agent 委派控制面 | Initiatives, Projects, Cycles, Issues, Triage, Asks, Loops | 一等公民 `actor` 委派 + AIG 四项原则 + 人类独占合并责任 | 官方 MCP Server + `AgentSessionEvent` Webhook + Slack/GitHub | Workspace 指南 + Issue 原生清单/附件链接 + 团队 Skills |
| **Raycast** | 键盘优先全局启动器与 Quick AI 中枢 | Quick AI Bar, AI Commands, Notes, Extensions, Quicklinks, Teams | Raycast Teams 共享预设与管理员 API/AI 策略 | 双向 MCP（`@mcp` + 输入栏交互式表单 + `v2.13` Server）+ 故障诊断 | Raycast Notes(`⌘+J`) + Teams 共享 Commands/Snippets/Extensions |
| **Lares（现状）** | 个人管家向通用控制面，但混入研发/漫剧耦合 | `Goal`/`Run`/`BotProfile`/`AgentTeam`；3 套分裂团队模型（`teams`/`social`/`scenarios`） | 单一 `PA_OWNER_REF`（无 RBAC）；`TEAM_PLAYBOOKS` 硬编码 4 个研发席位 | 3 套分裂栈（`ConnectorsPage`、`ConnectorsPanel`、`ChannelsPanel`）；混杂格式且违反 Fail-Closed | `LibraryPage` 四标签割裂（`AssetsBrowser` v1/v2 冲突、Apple Photos 克隆、5 套分散记忆/技能/PromptApp 存储） |
| **Lares（目标）** | **通用 Agent Team 与 Agent Bots 控制面及协作平台** | 统一 `AgentTeam`/`BotProfile`/`GroupThread`/`RunKernel`/`ExecutionLease` | 多租户 RBAC、DAG/角色委派、5s/10s SLA、预算熔断、Triage 闸门 | 统一 `ChannelGateway` + MCP 网关、零 JSON 向导、结构化 9 态健康机与 Fail-Closed | 统一通用 Agent 资产注册中心（Skills/Memory/PromptApps/Blueprints/Files），含生命周期、`version_history` 与 Team/Bot ACL |
| **Herdr（0.9.5 现状）** | 独立终端原生编码 Agent 工作区多路复用器 | `workspace`/`tab`/`pane`/`worktree`/`agent`（Protocol 22，`herdr.sock`） | 24 类 CLI Agent 启停与状态探测（`idle\|working\|blocked\|done\|unknown`） | 自带插件运行时（`ovis`/`feishu-notify`/`pane-title`）与 18 项 Agent hook | 无通用记忆/资产中心；聚焦终端上下文与侧栏摘要格式化 |
| **Herdr（目标）** | **独立终端 / Worktree / 宿主执行层** | 强化 `Worktree` 声明式配置（对标 `orca.yaml`）、`AgentSession`、PTY 与节点上报 | 聚焦本地/远程 CLI Agent 舰队并发调度与生命周期探测 | 专注 CLI Agent Hooks 与开发者插件；通过 `lares-node` 向 Lares 提供可选执行适配器 | 仅保留仓库级缓存共享配置与终端会话日志，不侵占控制面记忆与资产库 |

### 3.2 矩阵 B：审批安全、触发器、执行宿主、输入栏 UX 与跨端协同

| 产品 / 系统 | 审批与安全边界（Approvals & Safety） | 触发器与定时任务（Triggers / Cron） | 执行宿主与 Worktree（Execution Host / Worktrees） | 双端输入栏与悬浮条（Composer / Floating Bar） | 移动端与远程协同（Mobile / Remote） |
|---|---|---|---|---|---|
| **OpenClaw** | Exec Approvals 常驻台账 + real-path/哈希防 TOCTOU + 后台审批防刷屏定向投递；端口暴露风险高 | 持久化 SQLite Cron（Main Session 事件注入或隔离任务），需 `operator.admin` | 直接运行于 Gateway 宿主机或 Windows Node；无 Worktree 隔离 | Control UI Web 面板，按 Binding 独立隔离错误/加载态 | 原生 macOS/iOS/Android 客户端接收 `operator.approvals` 授权 |
| **Cindy** | 远程授权卡片（文件/高危命令/IM）；缺乏形式化对账 | 定时后台 Routines（每日分诊与报告） | 本地 Electron 桌面宿主操作文件与已登录应用；无 Worktree | 桌面与移动端统一任务输入，支持线程中无缝切换 Harness | **标杆级** Expo 移动端远程指挥中心（WebRTC 审批、弱网续传、活性指示） |
| **Hermes** | `execute_code` 审批；子 Agent 冒泡 + `top_level_only` 禁改全局白名单；`/memory approval` | `cronjob_manage`（自然语言/Cron、全 Agent、**零 LLM 纯脚本**、Webhook） | 本地/VPS 常驻 Gateway，关闭 SSH 不中断后台运行 | React/Ink TUI 粘性输入栏 + 模式/模型/子 Agent 浮层 | 主要依赖 Telegram/Discord/Slack/Signal 等 IM 网关与语音消息远程交互 |
| **Orca** | 围绕代码 Diff 审阅与人工 Merge 门禁 | 仅支持 Worktree 生命周期钩子与外部 Ticket 触发 | **标杆级** `git worktree` + `orca.yaml` 共享缓存 + Ghostty/WebGL 终端 + SSH/云 VM | 终端分屏旁配任务对话与内联 Diff 审阅 | iOS / Android 移动端伴侣监控并行编码舰队 |
| **T3** | T3 Code 移动端设备配对审批；双层配额透明防超支 | 无自主后台 Cron/触发器 | 本机 CLI Harness + 每线程 `git worktree` + T3 Connect 隧道 | **极简标杆**：零冗余 Chrome、无缝模型切换与本地优先秒开 | Web（`app.t3.codes`）+ iOS/Android 远程接入桌面端运行中线程 |
| **Claude Desktop** | Installed App 分级权限 + 用户 OAuth 继承 | Cowork 支持本地定时知识任务 | 本地桌面沙箱，无多机 Fleet 与 Git Worktree | **标杆级**左侧输入 + 右侧版本化分栏 Artifacts 画布 | Claude iOS/Android 官方 App（云端会话同步，非控制本地桌面节点） |
| **Linear** | 人类独占最终问责与合并权；Triage 收件箱隔离自动噪声；5s ACK / 10s 心跳 | **Loops**（定时/Webhook/Slack/GitHub 触发，预付 Credits 计费） | 云端托管 Coding Sessions + 外部 Webhook 执行体 | `Cmd/Ctrl + J` 全局命令条 + 原位 `@Agent` 提及与透明状态条 | 移动端审批/分诊通知；无自有本地节点调度 |
| **Raycast** | 逐扩展共享开关 + 团队管理员策略；无长程后台审批台账 | 无长程自主调度引擎 | 本地桌面（macOS/Windows）+ Browser Use | **悬浮标杆**：全局 Quick AI 悬浮条、`@` 上下文拼接、**输入栏内交互式 MCP 表单** | Raycast for iOS（自定义键盘、Notes、Quicklinks、AI Credits） |
| **Lares（现状）** | `ReceiptGate` 强制要求 `WorktreeLease`；`ConnectorsPage` 违反 Fail-Closed；缺少 `top_level_only` | **4 套割裂引擎**（`scheduler.ts`、`routines/`、`events/`、`proactive/` 未挂载） | `main.ts` 旁路直连 `herdr.sock`；`lares-node` 零端口但 `herdr attach --pane` 命令失效 | **3 套冲突输入栏**：`ThreadComposer`(1526 行、`dense` 死参数、`picker` 未渲染) vs `CenteredAgentBar`(1135 行裸 `<textarea>`、指令漏发为纯文本) | `apps/mobile` 为未接线组件库；`apps/web/src/components/mobile` 另起炉灶；`desktop/capsule.go` 默认跳已弃用 `/dispatch` |
| **Lares（目标）** | 通用 `ExecutionLease` + 常驻授权台账 + `top_level_only` 护栏 + `/memory approval` + 严格 Fail-Closed & 对账 | **单耐久调度分发器**（Cron/Webhook/Event/零 LLM 脚本模式、静默时段、DLQ 重放） | 以 `FleetHub -> lares-node`（stdio 零端口）为唯一多机执行通道；Herdr 降为可选 Dev 适配器 | **双端统一内核**：`PromptComposer` + `useComposerSession` 驱动 `ThreadComposer` 与悬浮 `CenteredAgentBar`（含 `@` 提及与交互式表单） | 统一 PWA / Capacitor 原生壳直连 `/v1/*` + E2EE 配对 + 断点续传 + 一键远程审批；修复桌面胶囊默认路由 |
| **Herdr（0.9.5 现状）** | 本地 `herdr.sock` 权限控制；无 Lares 控制面预算与 RBAC | 基于 Pane 状态变化事件触发插件（如 `feishu-notify`） | 原生 `herdr worktree` + `herdr machine` SSH 远端 + 本地 PTY 多路复用 | 原生终端多窗格交互与前缀快捷键 | 通过 `devswha.ovis`（v0.5.1）插件提供浏览器/手机侧 PTY 远程访问 |
| **Herdr（目标）** | 严格恪守宿主机/沙箱与进程隔离；向 `lares-node` 暴露结构化状态而非原始高危旁路 | 聚焦 Worktree/Pane 生命周期事件与 Hook 订阅 | 补齐 `orca.yaml` 级共享缓存声明与精确终端协议兼容性（与 `lares-node` 对齐 `herdr agent attach` 与 `resize` 语义） | 专注终端原生 TUI / WebGL 透传体验（供 Lares Fleet 懒加载 `@xterm/xterm` 栅格逃生口消费） | 可通过自带插件或作为 `lares-node` 下游执行引擎间接接受 Lares 移动端远程观测 |

---

## 4. 行业演进逻辑与对 R1 / R2 / R3 的直接设计输入

### 4.1 为什么行业会必然分裂为 Archetype A vs Archetype B/C/D？

从 2026 年八大产品演化轨迹可以看出，Agent 基础设施正在发生一次不可逆的**结构性正交拆分**：

1. **执行机械性（Execution Mechanics — Archetype A）与协作治理性（Coordination & Governance — Archetype B/C/D）的物理边界不同**：
   - **Archetype A**（Orca、T3 Code）解决的是“*一个或几个代码 CLI 进程如何在本机/远程目录互不踩踏地改代码、跑测试、看 Diff 并预览网页*”。其核心约束是文件系统快照（`git worktree`）、依赖软链共享、伪终端流（PTY）与本地进程保活。
   - **Archetype B/C/D**（OpenClaw、Hermes、Linear、Claude Desktop、Raycast）解决的是“*人类用户或团队如何安全、低摩擦地组织一批具备记忆、技能、预算与外部系统连接能力的 Agent，在正确的时间响应事件、产出可交付资产、并在越界前请求人类审批*”。其核心约束是身份与权限（RBAC/ACL）、状态机对账、连接器健康与 OAuth 生命周期、上下文与记忆治理、以及跨桌面/Web/移动端的低延迟交互。
2. **混装的代价已在真实产品与当前仓库中充分暴露**：
   - **安全代价（OpenClaw 教训）**：把公网渠道入口与高权限本地 Shell 执行混在同一个监听端口进程里，导致间接提示注入与远程端口暴露直接升级为宿主机沦陷。
   - **泛化受阻（Lares 现状教训）**：在 `/Users/yeisme/workspace/lares` 中，由于早期将研发交付流水线当成默认心智，`server/src/run-kernel/receipt-gate.ts` 要求验收必须具备 `WorktreeLease`（`local_dir`），`server/src/team-playbooks.ts` 强制每阶段绑定 `herdr_template` 与 `pa-implementer`/`pa-reviewer` 席位，导致通用 Agent Team（行政幕僚、财务巡检、客服运营、研究分析）无法自然落地。
   - **双端断链（`lares-node` 与 `herdr 0.9.5` 现状教训）**：`server/src/main.ts` 绕过 `FleetHerdrCoreClient` 直连 `herdr.sock`，同时 `node/internal/herdr/attach_unix.go` 调用了 `herdr 0.9.5` 并不存在的 `herdr attach --pane` 命令，证明“控制面越界直插执行细节”必然引发脆弱性。

### 4.2 对 R1（Lares 与 Herdr 双产品边界及桥接协议）的直接设计输入

1. **确立双产品独立运行与零循环依赖原则**：
   - **Herdr 独立闭环**：作为终端原生工作区与 Worktree/Harness 编排层，独立服务开发者终端场景（拥有 `worktree` 声明式共享缓存、`pane`/`tab`/`workspace` 拓扑、24 类 CLI Agent 生命周期探测与本地/SSH 远端执行）。
   - **Lares 独立闭环**：作为通用 Agent Team 与 Agent Bots 控制面，独立运行在无 Herdr、无 Git 的环境中（通过 `server/` + `PGlite/Postgres` + 原生 LLM/MCP/SaaS 连接器 + `RunKernel` 非 Git 验证策略）。
2. **确立唯一合法桥接链路与状态契约**：
   - 严格收敛为 **`Lares ControlPlane -> FleetHub -> lares-node (lares.node.v1 stdio NDJSON, zero listening ports) -> Herdr Adapter (可选)`**。
   - 废弃 `SocketHerdrCoreClient` 与 `HerdrWorkspaceSync` 对 `~/.config/herdr/herdr.sock` 的直连旁路；启用并持久化 `FleetHerdrCoreClient`。
   - 修复 `node/internal/herdr/` 与 `herdr 0.9.5` 协议漂移（`attach_unix.go` 对齐 `herdr agent attach`，明确 `pane.resize` 使用相对方向而非行列并保留 `native` `raw` PTY 路径）。
   - 借鉴 **Linear 5s ACK / 10s 心跳 SLA** 与 **Hermes 断连不断流网关**，在 `RunKernel` 中将 `WorktreeLease` 泛化为多态 `ExecutionLease`（支持 `tool_receipt` / `structured_output_schema` / `human_attestation` / `worktree_command`），断网或进程失联统一落入 `unknown -> reconcile`，严禁盲目重试。

### 4.3 对 R2（`library/`、输入栏解耦与连接器 Mock 矩阵）的直接设计输入

1. **资产管理（`apps/web/src/pages/library/`）**：
   - 吸收 **Claude Desktop Projects/Artifacts**（版本化分栏产物与权限分级）+ **Raycast Teams**（团队共享 Commands/Presets）+ **Hermes `/memory approval`**（受控记忆写入）。
   - **近期止血**：清理 `AssetsBrowser.tsx` 与 `LibraryTopBar.tsx` 重复 `data-testid="assets-toggle-tree|preview"`、重复标签表单及失效的 `ViewPopover` 排序与侧栏折叠绑定。
   - **中长期架构**：建立通用 **Agent 资产注册中心**（统一 `artifact`、`workspace_file`、`skill`、`memory`、`prompt_app`、`blueprint`、`bot_preset`），补齐生命周期（`draft | active | deprecated | archived`）、不可变 `version_history` 引用与团队/Bot ACL，并将 `PhotosWallView` 等过度娱乐化克隆视图降级/剥离。
2. **输入栏与悬浮条（`PromptComposer.tsx`、`ThreadComposer.tsx`、`CenteredAgentBar.tsx`）**：
   - 吸收 **Raycast Quick AI Bar**（全局 `@` 上下文组合 + 输入栏内交互式 MCP 参数表单）与 **T3 Code**（极简零延迟模型/Harness 切换）。
   - 确立 **`PromptComposer`（`@pa/ui-kit`）+ 共享 `useComposerSession` 内核**为唯一底层输入引擎：同时驱动全功能 `ThreadComposer` 与全局悬浮 `CenteredAgentBar`（彻底淘汰其裸 `<textarea>`、重复命令表、未挂载的 `GlobalBotDock.tsx` 与 `ThreadChatView.tsx` 遗留 `Composer`）。
   - 修复 `ComposerToolbar.tsx` 遗漏渲染 `picker`（恢复 `/attach`），收敛冲突的 `EngineModelConfigPopover`（剥离其内部硬编码 `MOCK_*` 与裸 `fetch`）与 `RuntimeModelPicker`，并确保 `CenteredAgentBar` 与 `ThreadComposer` 统一执行危险命令 `<Dialog>` 二次确认与 `unknown -> reconcile` 恢复，绝不把未匹配 `/plan` 当纯文本发出。
3. **连接器预设矩阵与 Fail-Closed 门禁（`packages/api-mocks/`）**：
   - 吸收 **OpenClaw**（按 Binding 独立隔离的加载/错误态与 TOCTOU 安全校验）、**Raycast**（显式 MCP 连接错误诊断与参数表单）与 **Linear**（5s/10s 超时降级）。
   - 统一 `connectors-inbox.ts`、`runtime-todo.ts` 与 `channels.ts` 的状态枚举，在 `packages/api-mocks/` 中补齐完整 **9 态预设矩阵**：`normal`（正常）、`unauthorized`（401 未授权）、`expired_token`（凭证过期需重授）、`rate_limited`（429 + `retry_after_ms`）、`config_missing`（配置缺失/未安装）、`degraded_partial`（部分降级）、`timeout_unreachable`（网络超时/不可达）、`reconcile_required`（`unknown` 待对账）、`empty`（空数据）。
   - **严修红线漏洞**：立即修复 `ConnectorsPage.tsx` 在未带 `?mode=mock` 时用 `defaultCatalogRecords()` 静默吞掉接口报错的行为，统一通过 `isMockRequested` / `isMockModeEnabled` 强制 **Fail-Closed**。

### 4.4 对 R3（全仓清理与通用 Agent Team / Bots 补齐路线）的直接设计输入

1. **清理重叠孤岛与过度耦合研发/垂类模块**：
   - **后端收敛**：合并 3 套 Team 模型（`teams/`、`social/`、`scenarios/`）、4 套触发调度引擎（`scheduler.ts`、`routines/`、`events/`、`proactive/`）、3 套连接器/渠道层（`connectors.ts`、`connectors-office/`、`channels/`）与 3 套检查点机制；将纯漫剧/商业化垂类表（`lares_crew_sessions`、`lares_media_jobs`、`manga-drama-crew` 等）与研发专用 Playbook 降级为可选扩展包或移交 Herdr 侧。
   - **前端与死代码清理**：合并 `OmnichannelInbox` 与 `InboxView` 为借鉴 **Linear Triage** 的统一分诊收件箱；合并 `BotManagement`/`BotsManagePage`/`TeamsManagePage` 入口；清理 `packages/bff-client/dist/`、未挂载的 `TriggersWorkbench.tsx` 家族、`components/apparatus/`，以及 `GuidePage.tsx`/`ShellSidebar.tsx`/`mobile-tabs.ts`/`desktop/capsule.go` 中遗留的 `/workbench`、`/dispatch`、`/market`、`/media` 失效路由。
2. **补齐生产级通用 Agent Team / Bots 核心短板**：
   - **多用户与 RBAC**：打破 `PA_OWNER_REF` 单主人限制，建立 Workspace 级 `owner | admin | operator | viewer` 与 Bot/Connector 粒度的 ACL。
   - **统一触发中心 + 零 LLM 脚本模式**：对标 Hermes `cronjob_manage`，支持 Cron/Webhook/事件与低成本确定性脚本巡检，配齐 DLQ 与静默时段。
   - **常驻授权台账与安全护栏**：对标 OpenClaw Exec Approvals + Hermes `top_level_only` + `/memory approval`，实现带过期时间、使用次数、子 Agent 提权拦截与双向可控脱敏的 `ChannelGateway`。
   - **真实移动指挥端**：打通 `apps/mobile/` + `apps/mobile-native/` 与 `apps/web/` 重复的移动审批层，对标 Cindy 落地 Web Push、E2EE 配对、断网 `since_seq` 续传与单手审批闭环。

---

## 5. `AGENTS.md` 硬性不变量合规声明

本文全部设计输入与后续 R1/R2/R3 架构规划严格遵守 `/Users/yeisme/workspace/lares/AGENTS.md` 全部不变量：
1. **禁止 `-race`**：任何验证命令或流程设计均不得包含 `go test -race` 或等价竞争检测。
2. **禁止重型编辑器/状态壳**：不引入 Monaco、CodeMirror、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；保留 `apps/web/src/pages/fleet/` 按需懒加载 `@xterm/xterm`（含 `addon-fit` / `addon-search` / `addon-web-links`）及栅格逃生口的既定例外，输入栏统一基于轻量的 `@pa/ui-kit` `PromptComposer` 演进。
3. **`lares-node` 零监听端口**：始终保持 stdio NDJSON（`lares.node.v1`）与回环隧道默认限制，不效仿 OpenClaw 暴露本地 HTTP/WS 端口。
4. **UI 门禁合规**：Web 新增与改造方案不引入额外 `.css`、裸 CSS 选择器、硬编码 hex 颜色或原生 `<select>`，确保通过 `scripts/check-ui-selectors.mjs`。
5. **Fail-Closed 与未知不对重**：非 `?mode=mock` 严格拒绝假数据回退，`unknown` 状态仅触发对账（`reconcile`）而非盲目重试。
6. **集成测试证据**：后续各实施阶段验收证据须脱敏落盘至 `temp/integration-test-runs/<run-id>/summary.json`（`status: passed`）。
