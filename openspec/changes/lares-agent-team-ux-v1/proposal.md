# Lares Agent Team UX v1

## Why

2026-11-19 的反馈指出 Bots / 编队 / herdr 三块工作台在体验上的五个缺口，且根因都已定位：

1. **herdr 模式 TUI 卡顿、一直「正在重连」**：`apps/web/src/pages/fleet/TerminalView.tsx` 的连接 effect 依赖里有 `onSnapshotText`，而 `BotsPage.tsx`（~1315）、`ThreadDrawer.tsx:194` 都传内联箭头函数，`WorkspaceDeck` 原样透传——父组件每次重渲染都会关掉并重开 WebSocket；`attempt` 也在依赖里，每次重试都重建连接。帧是整屏文本替换（`setFrame(f)` + `parseAnsi(frame.text)` 全量重解析），没有增量，长输出时主线程被打满。
2. **herdr 没有原生视图**：今天能看到 herdr 的唯一方式是 TUI 文本帧；pane / agent / turn / label 这些控制面已有的结构化事实（`HerdrAgentProjectionItem`、`FleetThread`）没有自己的页面。
3. **编队管理与调度没有设计**：`AgentTeamItem` 已有 `members[].role`、`policy.max_concurrent_runs`、`approval_tier_ceiling`、`budget_units`、`collaboration_mode`，但 UI 只按编队分组列成员，没有角色 / 能力 / 并发 / 依赖 / 交接 / 审批 / 容量的信息架构。
4. **Agent 悬浮球不能拖**：`AgentBubble.tsx` 只能按 `AgentBubblePref.corner`（br/bl/tr/tl）四角固定定位，没有拖拽、吸附、记忆坐标，也没有在球被遮挡时把它叫回来的快捷键。
5. **整体交互设计缺位、视觉需要打磨**：状态语义（运行中 / 等你 / 陈旧失联 / 对账）在各页不一致，浮层层级与密度节奏没有成文约束。

## What Changes

本 change 只冻结规格与设计（spec / 设计文档 / 静态设计稿 / 截图），**本轮不改 `apps/web` 与 `packages` 生产代码**；实现放进下一波，按 `tasks.md` 拆分。

- 新增能力 `agent-team-orchestration`：编队编排看板的 IA 与行为——角色、能力标签、并发上限、依赖、交接、审批闸、容量条。
- 新增能力 `herdr-native-session-view`：herdr 原生会话视图（pane → agent → turn → label），原生优先，TUI 只作逃生口。
- 新增能力 `terminal-stream-stability`：终端流连接生命周期只由 `threadRef / transport / caps` 决定；回调走 ref；增量帧；带抖动的退避与可见的连接状态；上限后停在「已断开 · 手动重连」。
- 新增能力 `floating-dock`：悬浮球与浮层可拖、吸附、记住位置、键盘可移动、`⌘⇧J` 召回。
- 新增能力 `agent-state-semantics`：运行中 / 等你 / 陈旧失联 / 对账的统一状态语义；**陈旧不给重试只给对账**。
- 新增设计文档 `docs/design/agent-team-ux.md`（IA、编排模型、状态语义、herdr 原生与 TUI 边界、浮层规范、密度与节奏）。

## Dependencies

- 依赖既有规格：`agent-teams`、`agent-status`、`thread-terminal-herdr-v2`、`fleet-hub`、`approval-hardening`、`recovery-idempotency`、`motion-tokens`、`design-tokens`、`side-pane`。
- 依赖既有契约：`AgentTeamItem` / `AgentTeamMember` / `AgentTeamPolicy`、`HerdrAgentProjectionItem`、`FleetThread`、`AgentBubblePref`、`openTerminal`（`packages/api-client/src/fleet-api.ts:334`）。
- 契约缺口（下一波需要控制面补字段，补不上的字段一律按降级路径显示「未接入」）：成员能力标签、成员级并发、任务依赖边、交接记录、turn 列表与 label。

## Scope

- `apps/web` 的 Bots / 编队 / Fleet / 外壳浮层（下一波实现）。
- `packages/ui-kit` 的 PaneChrome / 状态徽标 / 浮层原语（下一波实现）。
- `packages/client-core` 的 `AgentBubblePref` 扩展（坐标 + 吸附边，旧 `corner` 兼容读取）。

## Non-goals

- 不改控制面写入语义；任何「重试」「接管」「批准」仍走既有 Application Command 与审批闸。
- 不做自动对账、自动重试、乐观状态。
- 不引入新的 UI 框架或终端模拟依赖之外的第三方库（是否引入 xterm.js 由 W2 的实测决定，见 design.md「终端渲染选型」）。
- 不恢复独立 Auctra GUI、Workbench 或 scaena-studio。

## Owner and boundary

Owner 是 `agent/lares`（Web 工作台 `apps/web` + 共享包 `packages/*`）。herdr 原生事实由 lares 控制面投影提供，Web 只读投影、写入走控制面命令；herdr 进程本身不在本 change 的修改范围内。
