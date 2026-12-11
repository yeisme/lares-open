# 设计：Lares Agent Team UX v1

> 完整的交互与视觉规范见 [`docs/design/agent-team-ux.md`](../../../docs/design/agent-team-ux.md)；静态设计稿在 `~/herdr-survey/lares-design/`（预览 http://192.0.2.10:4239）。本文件只记录架构决策、数据流与取舍。

## Context

- 编队契约 `AgentTeamItem` 已有角色、策略与用量，但页面只把成员按编队分组列出来。
- herdr 只能通过 `TerminalView` 看 TUI 文本帧；`HerdrAgentProjectionItem` 的 `state / state_seq / resume_capability / events_lost / pending_question / transcript_available / pty_available` 没有专属视图。
- `TerminalView` 的连接 effect 依赖 `[transport, threadRef, attempt, connectSeq, onSnapshotText, interactive, capsPending]`，调用方传内联 `onSnapshotText`，于是父组件每次渲染都重连。
- 悬浮球只有四角（`AgentBubblePref.corner`），没有拖拽。
- 既有纪律：无橙色强调；选中态只用中性底色，不画彩色竖条；状态不明只给对账；`null` 不渲染成 0；动效 enter-only 且尊重 reduced motion。

## Goals / Non-Goals

**Goals**：五个问题各自变成可验收的 Requirement，每条带降级路径；下一波可以按 `tasks.md` 直接开工。

**Non-Goals**：本轮不改生产代码；不新增控制面写入语义；不做自动对账。

## 决策 1：信息架构——编队是一级对象，herdr 原生视图挂在 Agent 下

```mermaid
flowchart LR
  subgraph Shell[外壳]
    Top[顶栏：要你处理 · 快捷栏 · 看板]
    Ball[悬浮球 ⌘J / 召回 ⌘⇧J]
  end
  Top --> Teams
  Teams[编队 /teams] --> Board[编排看板：泳道=角色 · 卡=任务]
  Board --> Member[成员详情 /bots/bot/:ref]
  Member --> Native[herdr 原生会话 /bots/bot/:ref/herdr]
  Native -->|逃生口| TUI[TUI 终端抽屉]
  Board --> Approvals[审批与对账 /quests?tab=reconcile]
  Native --> Approvals
```

- 编队页从「分组列表」升级成「编排看板」：泳道按角色（lead / worker / reviewer / observer），卡片是 Run / 任务，泳道头显示并发 `active/max` 与容量条。
- herdr 原生视图是成员详情下的一个 tab，默认打开；TUI 只在原生视图里以「打开终端」按钮进入抽屉。
- 审批与对账汇总到一个队列，从顶栏「要你处理」直达。

## 决策 2：统一状态机，陈旧只给对账

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: 控制面派发
  running --> waiting_human: 审批 / 提问卡
  waiting_human --> running: 你批准或回答
  running --> done
  running --> failed
  running --> stale: 最后活动超过 STALE_RUN_MS（2h）
  waiting_human --> stale: 最后活动超过 STALE_RUN_MS
  running --> lost: events_lost / observability_disconnected
  stale --> reconciling: 你点「对账」
  lost --> reconciling: 你点「对账」
  reconciling --> running: 控制面确认仍在跑
  reconciling --> done: 控制面确认已结束
  reconciling --> failed: 控制面确认失败
  reconciling --> unknown: 对账也拿不到事实
  unknown --> reconciling: 再次对账
  failed --> queued: 你显式重试（新 Run）
```

- `stale` / `lost` / `unknown` 三态**只暴露「对账」一个动作**，不出现「重试」「继续」；重试只在控制面确认 `failed` 后出现，且会产生新的 Run（幂等键走 `recovery-idempotency`）。
- 前端判定 `stale` 复用 `live-run-model.ts` 的 `isStaleLive`（只对 thinking / tool 生效）；`lost` 来自 `HerdrAgentProjectionItem.events_lost` 或 `FleetThread.observability === 'observability_disconnected'`。

## 决策 3：终端流——连接生命周期与渲染解耦

```mermaid
sequenceDiagram
  participant P as 父组件（BotsPage / ThreadDrawer）
  participant V as TerminalView
  participant C as useTerminalStream
  participant S as fleet WS
  P->>V: threadRef, onSnapshotText(内联)
  V->>C: callbacksRef.current = {onSnapshotText}
  Note over C: effect 依赖只含 transport / threadRef / caps.ready
  C->>S: POST ticket → WS open
  S-->>C: history / state / frame{seq,text}
  C->>C: seq 去重；按行 diff 出脏行
  C-->>V: 脏行集合（rAF 合帧）
  S--xC: close
  C->>C: 退避 1s·2s·4s·8s·15s ±20% 抖动，最多 5 次
  C-->>V: state=reconnecting(n/5) → 上限后 disconnected
  V-->>P: 「已断开 · 手动重连」
```

- `onSnapshotText` 等回调进 `useRef`，**不进 effect 依赖**；重试计数放在 effect 内部的闭包里，不用 `attempt` state 触发重建。
- 帧按 `seq` 单调接收；按行做 diff，只重解析脏行的 ANSI；渲染用 `requestAnimationFrame` 合帧，同一帧内多次 `frame` 只渲染最后一个。
- **终端渲染选型**：先做「行级 diff + 虚拟化」（零依赖，可验证），若 W2 的基准（10k 行、每秒 30 帧）在 1440 宽下主线程长任务 > 50ms 仍超过 5%，再切 xterm.js（headless 解析 + canvas 渲染）。理由：多数 herdr 输出是行追加，行级 diff 足够；xterm 体积约 300KB，留作第二方案。
- 致命错误码（`not_found / origin_forbidden / fleet_requires_auth / feature_disabled`）不重连，直接给出原因与去处。

## 决策 4：herdr 原生优先，TUI 只是逃生口

- 原生视图展示：pane 列表（`pane_ref / workspace_ref / state / last_seen_at`）→ agent（`agent_ref / controller_owner / resume_capability`）→ turn 时间线（有 `transcript_available` 时显示结构化回合，否则显示「回合记录未接入」）→ label（控制面给的标签；没有就不显示，不造默认值）。
- 提问卡（`pending_question`）在原生视图里直接点按回答；接管（`controller_owner` 变更）走控制面命令并要求确认。
- TUI 入口只在 `pty_available` 为真时出现，打开的是抽屉而不是整页替换；关闭抽屉即断开 WS。

## 决策 5：悬浮球——自由坐标 + 吸附边

- `AgentBubblePref` 扩展 `{ x, y, edge: 'left'|'right'|'top'|'bottom' }`，读旧数据时由 `corner` 推导；写入一律新字段。
- 拖拽用 Pointer Events + `setPointerCapture`，移动 > 4px 才判定为拖（避免误吞点击），松手吸附到最近边并避开 `dockInsets()`。
- 键盘：球聚焦时方向键每次移动 16px（Shift 64px），`Enter` 打开；全局 `⌘⇧J` / `Ctrl⇧J` 把球召回到默认位置（右下）并聚焦。
- 视口缩放后坐标按比例夹回安全区；动效只做吸附落位的 enter 过渡，reduced motion 下直接落位。

## Risks / Trade-offs

- 契约缺口（成员能力标签、依赖边、交接记录、turn 列表）需要控制面补字段 → 未补齐前一律显示「未接入」，不造假数据，不把 `null` 显示成 0。
- 行级 diff 对全屏重绘型 TUI（vim / htop）效果有限 → 已把 xterm.js 留作 W2 的第二方案，并以基准数据决定。
- 悬浮球可拖后可能挡住页面输入框 → 吸附时避开 `[data-page-composer]` 的包围盒；会话页仍不显示球（`pageHasComposer`）。

## Migration Plan

1. W1 先修终端连接生命周期（纯前端、无契约变更），立即消除重连风暴。
2. W2 推出 herdr 原生视图（只读），TUI 降为抽屉。
3. W3 编排看板（只读 → 带审批 / 交接写入）。
4. W4 悬浮球拖拽，`AgentBubblePref` 向后兼容读取。
5. 回滚：每一波都挂在 capability 或 feature flag 后（`fleet_terminal_v2`、`herdr_projection`、新 `team_board`），关掉即退回旧界面。

## Open Questions

- 研究文件 `~/herdr-survey/agent-team-design-research.md` 尚未落地；落地后在设计文档「研究吸收」一节逐条标注采纳 / 不采纳。

## 与园区、工坊、抽屉、悬浮球和泳道的关系（2026-11-21）

本节记录后续交付与本 change 的边界，避免把已交付的载体误判成旧任务的替代实现。

| 已交付载体 | 与本 change 的关系 | 结论 |
| --- | --- | --- |
| 园区 / 工作台舞台 | 以 Workbench 的可视化镜头承载运行事实、装置和遥测。它不拥有团队角色泳道、审批队列或成员级编排语义。 | 不取代 3.1–3.3，仍需沿 Agent Team projection 消费这些事实。 |
| 工坊 / Workbench 内置页 | 已挂入工作组，是 L1–L3 工作台的宿主场景。它不把 herdr TUI、Team Board 或 AgentBubble 规格作废。 | 不取代 2.1–2.4、3.1–3.4 或 4.x。 |
| 团队管理抽屉 | 以既有 side-pane 承载成员、编排、队列和成果，属于团队详情的浮层入口。它消费本 change 的状态语义，但不是新的写入协议。 | 不取代 2.4 的原生接管确认，接管仍需补既有控制面命令的专项测试。 |
| 悬浮球 | AgentBubble 已完成坐标迁移、拖拽、吸附、键盘移动、召回和 enter-only 动效。 | 取代 4.1–4.4 的“未开始/部分实现”判断，tasks 已改为已实现并附证据。 |
| 泳道 / Agent Team Board | 角色泳道、容量、依赖、交接和审批展示已在 Agents 页面实现。它是本 change 的实现载体，不是 Workbench 园区的替代物。 | 3.1–3.3 保持已实现，3.4 的 projection 字段也已由服务端与契约提供。 |

没有一项原计划在本轮被整体作废。需要人的接管确认、终端性能阈值和全量回归仍是独立验收条目。Workbench 的“园区”称呼不改变本 change 对 Agents 泳道和 herdr 原生会话的约束。
