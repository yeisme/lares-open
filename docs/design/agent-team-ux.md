status: frozen
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# Agent Team UX 设计规范

> 状态：v1 规格冻结（2026-11-19）。对应 OpenSpec change：[`openspec/changes/lares-agent-team-ux-v1`](../../openspec/changes/lares-agent-team-ux-v1/proposal.md)。
> 静态设计稿：`~/herdr-survey/lares-design/`（预览 http://192.0.2.10:4239），截图在 `shots/`。
> 本轮只出规格与设计，不改 `apps/web` / `packages` 生产代码；实现按 change 的 `tasks.md` 分波推进。

## 1. 要解决的问题

| # | 反馈 | 根因（已定位） | 规格 |
|---|------|----------------|------|
| 1 | Bots 页 herdr 模式 TUI 卡顿、一直「正在重连」 | `TerminalView` 连接 effect 依赖 `onSnapshotText`，调用方传内联函数，父组件每次渲染都重连；`attempt` 也在依赖里；帧整屏替换 + 全量 ANSI 重解析 | `terminal-stream-stability` |
| 2 | herdr 没有原生 Web 视图 | 只有 TUI 文本帧；`HerdrAgentProjectionItem` 没有专属界面 | `herdr-native-session-view` |
| 3 | 编队管理 / 调度没有设计 | 契约有角色与策略，界面只是分组列表 | `agent-team-orchestration` |
| 4 | 悬浮球不能移动 | `AgentBubblePref` 只有四角 `corner` | `floating-dock` |
| 5 | 整体交互设计缺位、视觉要打磨 | 状态语义、浮层层级、密度节奏没有成文约束 | `agent-state-semantics` + 本文 §6–§7 |

## 2. 信息架构

### 2.1 导航

```
顶栏（三组）：要你处理 · 快捷栏 1–9 · 看板 / 浮窗托盘
左侧场景导航：调度 │ 会话（Bots） │ 编队 │ 机群（Fleet） │ 工作 │ …
悬浮球：右下默认，可拖；⌘J 打开输入条，⌘⇧J 召回
```

### 2.2 层级与每页职责

| 层级 | 页面 | 只负责 | 不负责 |
|------|------|--------|--------|
| L1 | 编队 `/teams` | 编排看板：谁在做什么、并发 / 预算还剩多少、谁在等谁、哪些等你 | 单个 Agent 的细节、终端 |
| L2 | 成员详情 `/bots/bot/:ref` | 一个成员的身份、能力、当前 Run、历史 | 编队级容量 |
| L3 | herdr 会话 tab（成员详情下默认 tab） | pane → agent → turn → label 的结构化事实；提问卡；接管 | 原始字节流 |
| L3′ | 终端抽屉（逃生口） | 原始 TUI，只在 `pty_available` 时出现 | 作为默认视图 |
| 汇总 | 审批与对账队列 `/quests?tab=reconcile` | 所有「等你」项：审批、提问、对账 | 发起新任务 |

规则：**一页一个主问题**。看板回答「团队现在卡在哪」，成员详情回答「这个 Agent 在干什么」，队列回答「我现在要处理什么」。

## 3. 编队编排模型

| 概念 | 契约来源 | 界面 | 缺字段时 |
|------|----------|------|----------|
| 角色 | `AgentTeamMember.role` | 看板泳道，按活跃度排序、只给有卡片的角色开列、列宽随卡片数伸缩；无活跃 Run 的角色折叠成一行「Observer · 剧本助手 · 0/1 在跑」 | 归到「未分组」泳道 |
| 执行器 | herdr `agent_ref`、`pane_ref`、`workspace_ref`、`terminal_id` | 卡片上的执行器徽章（字标 + 品牌名：CX Codex / CC Claude Code / AC ACP / herdr；没有绑定执行器时写「执行器未接入」，不指向已删组件）+ 位置「pane %3 · ws_research」 | 位置写「无终端 · 控制面」或「未分配 pane · 排队」 |
| 能力 | `members[].capabilities` | 成员卡上的标签：调研、写作、代码、审稿 | 显示「能力未接入」 |
| 并发 | `policy.max_concurrent_runs`、`usage.active_runs`、`members[].max_concurrent_runs` | 编队头大号数字「3 / 3」+ 满载时反色文字徽章「满载」，泳道头 `active/max` | 成员级上限不显示；编队头仍显示 |
| 依赖 | `dependencies[]`（waiting → blocking） | 卡片「等上游：…」「阻塞 2 个下游」 | 隐藏依赖区，编队头注明「依赖关系未接入」 |
| 交接 | `handoffs[]` | 卡片时间线「从 Codex · 研究员 交给 撰稿人 · 调研已完成」 | 不显示时间线条目 |
| 审批 | `policy.approval_tier_ceiling`、`escalation` | 超过上限 → 卡片「等你批准 · 风险 T3」，进队列 | 审批按钮置灰「控制面未开放审批」 |
| 容量 | `policy.budget_units`、`usage.budget_used` | 编队头「38 / 120 单位」+ 色阶徽章：<70% 正常（中性）、70–100% 接近上限（`warning`）、>100% 超支（`destructive` 实底）；名册每行同样带徽章 | 显示「—」，不显示 0 |
| 协作方式 | `collaboration_mode` | 编队头标签：顺序 / 并行 / 评审回路 | 不显示 |

派活规则：并发已满时「派活」置灰并在旁边写出原因；不排隐形队列。

侧栏：「要你处理」inbox（P1 审批 / P2 提问 / P3 对账，带过期与「稍后提醒」）+ 可折叠编队名册（空闲编队折叠成计数行）。设计稿顶部的虚线斜纹条只是设计稿导航，**不属于产品界面**。

### 3.1 Agent Team projection contract

The existing `assistant.agent_team.v1` shape remains additive. New projection fields are optional so legacy and newly-created teams can omit data that their source does not provide:

```ts
type AgentTeamMember = {
  member_ref: string
  kind: 'bot' | 'herdr_agent' | 'unsupported'
  role: 'lead' | 'member' | 'reviewer' | 'unsupported'
  capabilities?: string[] | null
  max_concurrent_runs?: number | null
  joined_at: string
}

type AgentTeamDependency = {
  waiting_member_ref: string
  blocking_member_ref: string
}

type AgentTeamHandoff = {
  handoff_ref: string
  from_member_ref: string
  to_member_ref: string
  handed_at: string // ISO-8601 timestamp
  status: 'pending' | 'accepted' | 'declined' | 'completed' | 'failed'
}

type AgentTeamItem = {
  // ...existing fields...
  members: AgentTeamMember[]
  dependencies?: AgentTeamDependency[] | null
  handoffs?: AgentTeamHandoff[] | null
}
```

`waiting_member_ref` is the member waiting for `blocking_member_ref`; each handoff explicitly records sender, receiver, timestamp, and lifecycle status. Semantics are deliberately distinguishable: an absent field means the source has no capability/legacy record; `null` means the source explicitly reports that the projection is unavailable; an empty array means the source is available and currently has no entries. Producers must preserve `null` and `[]`; the normalizer must not synthesize empty arrays for absent fields. Seeded fixtures include populated capabilities/concurrency/dependencies/handoffs and `dependencies: []` on the daily steward team to keep the distinction testable.

## 4. 状态语义

| 状态 | 文案 | 色 token | 唯一 / 主要动作 |
|------|------|----------|-----------------|
| queued | 排队中 | `agent-idle` | 取消 |
| running | 运行中 · 已 12 分钟 | `agent-working` | 看详情 |
| waiting_human | 等你批准 / 等你回答 | `agent-waiting` | 批准 · 拒绝（带反馈）/ 点选回答 |
| stale | 可能已失联 · 等待对账 · 已 11 天无活动 | `agent-lost` | **对账** |
| lost | 事件已丢失 · 等待对账 | `agent-lost` | **对账** |
| unknown | 状态不明 · 等待对账 | `agent-unknown` | **对账** |
| done | 已完成 | `agent-done` | 看产出 |
| failed | 失败 · 原因 | `agent-blocked` | 重试（新建 Run） |

**陈旧不给重试只给对账。** stale / lost / unknown 只出现「对账」按钮；对账由控制面给结论，前端不猜。只有控制面确认 failed 后才出现「重试（新建 Run）」，重试使用幂等键产生新 Run。stale 判定沿用 `live-run-model.ts` 的 `STALE_RUN_MS = 2h`（只对 thinking / tool）。

其他纪律：计数不可得显示「—」，`null` 不渲染成 0；未知状态值归为 unknown，不猜成运行中。

## 5. herdr 原生视图与 TUI 的边界

**原生优先，TUI 只是逃生口。**

| 维度 | 原生视图 | TUI 抽屉 |
|------|----------|----------|
| 数据 | 控制面投影（结构化事实） | 终端字节流 |
| 默认 | 是 | 否，需点「打开终端」 |
| 出现条件 | 声明 `herdr_projection` | `pty_available` 为 true |
| 能做的事 | 看 pane / agent / turn / label、回答提问卡、接管（二次确认）、对账 | 直接敲键（需 `interactive`） |
| 关闭 | — | 关抽屉即断开 WS |

终端流本身的要求：连接生命周期只看 `threadRef / transport / caps`；回调走 ref；帧按 seq 单调、行级 diff、rAF 合帧；退避 1/2/4/8/15s ±20% 抖动最多 5 次，然后停在「已断开 · 手动重连」；致命错误码不重连。

## 6. 浮层与悬浮元素

### 6.1 层级（从下到上）

页面 → 侧栏 / 检查器 → 悬浮球、浮窗托盘 → 弹出菜单 / Popover → 对话框 / 底部抽屉 → 通知 Toast。

### 6.2 悬浮球

- **拖拽**：Pointer Events，移动 > 4px 才算拖；拖动时球半透明并显示吸附预览线。
- **吸附**：松手吸到最近的边，避开顶栏（`--hud-top-h`）、小屏底部导航、页面输入框包围盒；边距 12px。
- **记住位置**：写 `prefs.agentBubble = { x, y, edge, … }`；旧 `corner` 兼容读取。
- **键盘**：聚焦后方向键 16px、Shift+方向键 64px，Enter 展开；`⌘⇧J` / `Ctrl⇧J` 召回到右下并聚焦。可访问名「让 Lares 助手去做（⌘J）。可用方向键移动，⌘⇧J 召回」。
- **展开方向**：输入条朝视口内侧展开（吸左边时向右展开）。
- **动效**：只有吸附落位与展开的进入过渡（≤ 200ms），reduced motion 下直接落位；退出不做动画。

## 7. 密度与节奏

| 项 | compact | comfortable |
|----|---------|-------------|
| 列表行高 | 36px | 44px |
| 看板卡片内边距 | 8px | 12px |
| 泳道间距 | 8px | 12px |
| 正文字号 | 13px | 14px |
| 次要信息 | 11–12px，`muted-foreground` | 同左 |

- 间距只用 4 的倍数；同一卡片内最多三层信息（标题 / 一行元信息 / 状态）。
- 分隔用 hairline，浮起面用 `shadow-float`；不叠加边框 + 阴影。
- 选中态只用中性底色（`bg-muted`），**不画彩色竖条**；**无橙色强调**，强调色只用中性前景与 `agent-*` 状态色。
- 数字一律 `tabular-nums`；时长超过一天按「N 天」显示。
- 390 宽：看板泳道纵向堆叠、检查器改底部抽屉、页面无横向滚动。

## 8. 研究吸收

来源：`~/herdr-survey/agent-team-design-research.md`（2026-11-19 落地）。设计稿目录：`~/herdr-survey/lares-design/`。

### 8.1 三样必抄

| 研究条目 | 结论 | 理由 | 落到哪个场景 |
|----------|------|------|--------------|
| 可折叠 agent roster（working / failed / idle，idle 折叠成计数） | 采纳 | 多编队时先看到满载 / 超支，空闲的不占位置 | 场景 1 `team-orchestration` 右栏「编队」名册；场景 2 `agent-status-takeover` 成员列表折叠「空闲 / 排队 1 个」 |
| needs-you inbox（优先级、稍后提醒、过期、计数徽章） | 采纳 | 把审批 / 提问 / 对账收进一处，顶栏计数只算控制面条目 | 场景 1 右栏「要你处理」；场景 5 `approval-reconcile` 完整 inbox（按优先级 / 按编队 / 已稍后） |
| graph-thread 时间线 + checkpoint fork / 从这里重跑 | 采纳 | 回合可回溯可分叉，不覆盖主线 | 场景 3 `herdr-native-session` 回合线程（轨道 + 虚线分叉 + 对比主线） |
| 目标横幅（目标 / 回合 / 状态 / 还差什么） | 采纳 | 不读完时间线也知道进度 | 场景 3 顶部目标横幅 |
| 风险显式审批卡（目标、权限、花费、文件 / 命令影响、恢复） | 采纳 | 没有范围的审批没法判断 | 场景 5 完整审批卡（含过期、同类放行 24 小时、拒绝并说明）；场景 1 卡片内精简版 |
| 跨面 handoff（终端 / 手机 / 另一个成员，保留原会话） | 采纳 | 换地方继续不丢上下文 | 场景 2 右栏「换个地方继续」+ 带过去的上下文；场景 4 `floating-ball-overlay` 输入条「在完整页面继续（会话保留）」 |

### 8.2 五个常见错误

| 错误 | 结论 | 本设计的对策 |
|------|------|--------------|
| 所有 agent 塞进一个聊天 | 采纳（规避） | 按角色分泳道，每张卡一个 Run，原生视图按 pane 分 |
| 只有 working / done 两态 | 采纳（规避） | 八态统一文案（§4），陈旧 / 失联 / 不明只给对账 |
| 审批没有范围 | 采纳（规避） | 风险显式审批卡（8.1） |
| 没有交接与 worktree 归属 | 采纳（规避） | 交接记录 + 跨面交接；卡片标出执行器与 pane / 终端 |
| 把终端或转圈当成整个控制面 | 采纳（规避） | TUI 只作逃生口抽屉（§5） |

### 8.3 其他产品做法

| 做法（来源） | 结论 | 理由 / 场景 |
|--------------|------|-------------|
| 显示当前执行面（Warp） | 采纳 | 执行器徽章 + pane / 终端，场景 1、2、3、5 |
| 区分 host 与 agent 的状态来源（Zed） | 采纳 | 成员详情「控制者 / 在哪跑」分开写，场景 2 |
| 运行中会话锁定置灰（Devin） | 采纳 | 不可接管时「接管」置灰并写原因，场景 2 |
| 只在没交付时给重试（OpenHands） | 采纳 | 失败才给「重试（新建 Run）」，场景 5 |
| Stop agent 与 Stop sandbox 分开（OpenHands） | 部分采纳 | 原生视图「中断」只停回合；关终端抽屉只断开，不杀会话（场景 3）。停沙箱这一层 Lares 没有，不做 |
| worktree handoff（Codex） | 部分采纳 | 交接带产出路径；worktree 归属等契约补字段后再加 |
| 租约过期（Cursor） | 不采纳（本轮） | 控制面没有租约字段，不伪造倒计时；审批只显示过期时间 |
| 编辑状态再继续（LangGraph Edit state） | 部分采纳 | 分叉时可改输入；直接改主线状态风险太大，不做 |
| 看板式任务列（Vibe Kanban） | 采纳 | 泳道看板，但按角色而不是按状态分列 |

## 9. 状态机与降级路径

状态机把生命周期状态和观测状态分开处理。控制面确认的 queued → working → waiting_human → done 是可推进路径；failed 才允许新建 Run 重试。stale、lost、unknown 和 events_lost 都进入 reconcile_required，只能对账，不猜测为成功、失败或运行中。

| 状态 | 必需字段 | 缺失字段表现 | 降级动作 |
| --- | --- | --- | --- |
| queued | run_ref、created_at | 时长显示“等待时长未知” | 取消或等待并发位 |
| running | run_ref、started_at | 时长显示“运行时长未知”，token 显示“—” | 查看详情 |
| waiting_human | question/approval ref | 提示“提问/审批未接入” | 回答或审批 |
| stale | run_ref、last activity | 保留最后已知状态并标“陈旧” | 仅对账 |
| lost / events_lost | event cursor、lost_at | 事件卡显示“来源未接入” | 仅对账/重新连接观测 |
| unknown | source 或 projection | 状态文案“状态不明 · 等待对账” | 仅对账 |
| done | completion evidence | 产出字段缺失显示“尚无记录” | 查看产出 |
| failed | failure reason | 原因显示“失败原因未接入” | 重试（新建 Run） |

任何缺失数字都保留为 null、—或“未知”，不渲染成 0。状态徽章必须同时提供文字和来源，观测断开不改变 Run 的业务终态。

## 10. 浮层与悬浮球交互契约

浮层层级固定为页面 → 侧栏/检查器 → 悬浮球/托盘 → Popover → Dialog/底部抽屉 → Toast。悬浮球的既有四角偏好仍是当前实现，目标交互契约如下，未实现项在 tasks.md 保持未勾选。

- Pointer 移动超过 4px 才进入拖拽，按下到阈值以内视为点击。
- 松手吸附最近边，边距 12px，避开顶栏、窄屏底部导航和页面输入框包围盒，视口变化后夹回可见区域。
- 偏好目标结构为 {x, y, edge}，读取旧 corner 时兼容转换；写入失败不影响当前会话。
- 聚焦悬浮球后方向键移动 16px，Shift+方向键移动 64px。Enter 展开，Esc 收起。⌘J/Ctrl+J 切换输入条，⌘⇧J/Ctrl⇧J 召回右下并聚焦。
- 进入动效只允许吸附落位和展开，最长 200ms。退出不播放动画，reduced motion 直接落位。
- 键盘处理必须排除 input、textarea、select 和 contenteditable。确认类动作使用现有 Dialog，未接入命令显示“未接入”。

## 11. 泳道与任务板边界

泳道回答“哪个 Agent/角色正在做什么”，任务板回答“任务本身处于哪个工作阶段”。泳道按 AgentTeamMember.role 分组，卡片承载 Run、执行器、并发、审批、依赖摘要和产出入口。任务板保留待办的状态、优先级、截止日期、项目和依赖编辑。

泳道不复制任务板的编辑器、项目列或截止日期表单。任务板不伪造 pane、terminal、agent tree 或运行时容量。跨边界动作通过已有待办派发、Run 抽屉和对账命令完成，并携带原始 ref。成员能力、成员级并发、依赖边和交接记录字段缺失或明确不可用时，泳道显示“未接入”并保持只读。
