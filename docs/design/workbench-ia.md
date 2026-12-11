status: frozen
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# Workbench 信息架构

## 三栏职责

| 栏 | 层级 | 职责 | 主要问题 |
| --- | --- | --- | --- |
| 左栏 | L1 | 编队、泳道、并发、预算、依赖和交接摘要 | 团队现在卡在哪里 |
| 中栏 | L2 | 成员身份、能力、当前 Run、执行器、状态和产出 | 这个成员正在做什么 |
| 右栏 | L3 | herdr pane → agent → turn → label、提问卡、接管、回合时间线和终端抽屉入口 | 这一回合发生了什么 |

三栏共享同一个 owner、team、member 和 run 选择上下文。窄屏按 L1 → L2 → L3 折叠为纵向层级，语义不变。

三镜头共享选择上下文：编队镜头建立 team_ref，成员镜头在同一 team_ref 下更新 member_ref，回合镜头在同一 owner、team 和 member 范围内更新 run_ref/turn_ref。任一镜头切换选择时，其余镜头同步到对应的父级摘要或最新子级事实，返回上一级不会丢失已选上下文。窄屏折叠和深链进入沿用同一选择上下文，不复制一套局部选择状态。

## L1–L3 映射表

| 事实 | L1 编队 | L2 成员 | L3 回合 |
| --- | --- | --- | --- |
| team_ref / team_name | 编队头 | 面包屑 | 溯源元数据 |
| member_ref / role | 泳道卡片 | 身份头 | 回合参与者 |
| run_ref / lifecycle | 卡片状态 | 当前 Run | turn 状态 |
| pane_ref / agent_ref | 执行器摘要 | 执行器徽章 | pane / agent 节点 |
| budget_used / active_runs | 容量条 | 成员占用 | 当前回合消耗 |
| approval / question / reconcile | 要你处理摘要 | 可操作提示 | 原因、范围和处理动作 |

## 三镜头定义

1. **编队镜头**：选定 team，显示角色泳道、容量和阻塞关系。默认落在 L1，选择卡片后同步 L2 和 L3。
2. **成员镜头**：选定 member，显示身份、执行器、能力、当前 Run 和最近产出。默认落在 L2，右栏保留该成员的最新回合。
3. **回合镜头**：选定 run/turn，显示结构化回合事实、提问卡、接管确认和终端逃生口。默认落在 L3，左栏和中栏只保留溯源摘要。

## 事件到物理量

映射只有一份，在 `apps/web/src/pages/workbench/workbench-model.ts`，本页不再抄录：

- `QUANTITY_SOURCES`：每个物理量（键 = Apparatus 零件 `data-maps`）的零件、名称、所读投影、构成规则和单条贡献；`QUANTITY_IDS` 为全部键。
- `traceQuantities(data, log)`：从 `herdr_panes`、`runs`、`artifacts_recent` 投影与本地事件缓冲算出每个物理量由哪些记录构成，纸带反向高亮读 `records[].quantities`。
- `traceEventFields(event)`：事件卡字段 `kind` / `tool` / `agent_ref` / `t` / `dur_ms` / `files` / `first_line`，与 `server/src/workbench/routes.ts` 的事件行同规则。
- `traceDetail(record, runs, log)`：打开详情时按当前数据解析为 Run 回放、事件原文或「该事件已不存在 · 无法溯源」。

物理量必须来自控制面事件或可追溯投影。前端不根据缺失事件推算计数，不把 null 渲染成 0：拿不到的字段写「未知」，空数组写「无」，没有记录写「尚无事件」。

## Hover 溯源契约

所有可交互的状态、数字和徽章都提供 hover 与键盘可达的来源摘要，至少包含 source_ref、observed_at、projection 和 run_ref（如适用）。来源不可得时显示来源未接入，保留原字段状态。悬浮内容不改变主状态，也不触发重新请求。点击后可打开只读溯源详情，不能把 hover 文案当作控制面结论。

## 空值规则

null、缺字段和未知枚举分别保留为未接入、—或状态不明 · 等待对账。计数、预算和时长都禁止把空值转成 0。只有控制面明确发出零值时才显示 0。未知状态只能进入对账路径，不能推断为运行中或失败。

## 性能

预算：8 路 × 2000 事件时舞台 p95 帧时 < 20ms（≥ 50fps）。由 `apps/web/tests/e2e/workbench-perf.spec.ts` 守住，断言不放宽。

**场景**：8 个 working pane；16000 条 Run 经 `herdr_terminal_id` 挂到 8 路，铺在近 40 分钟内。采样期间，替身 EventSource 每 4ms 推一条 `herdr.state_changed`，比帧率更密。鼠标同时在 8 路 lane 中点之间来回扫 6 遍。

**方法**：`page.evaluate` 里连续记录 240 个 rAF 间隔，取 p50 / p95 / max，并 `console.log('workbench perf', …)`。Playwright `desktop-1440` 项目，headless Chromium，vite preview 产物。

**实测（2026-11-20，本机，同时有另一条 verify 在跑）**

| | p50 | p95 | max | p95 折合 fps |
| --- | --- | --- | --- | --- |
| 优化前 | 33.3ms | 50.1ms | — | 20 |
| 优化后，连续 10 次 | 16.7ms | 16.7–16.8ms | 33.3–50ms | 59.5–59.9 |

优化后 10 次全部通过。max 仍偶有 1 帧落到 33–50ms，是单帧掉帧，不影响 p95。

**处理过的瓶颈**

- **逐事件全量重算**：SSE 每条事件都换快照，舞台、遥测、溯源每次都按 16000 条 Run 重算，Run 时间还要反复 `Date.parse`。
  - 快照与事件缓冲用 `useFrameValue`（`frame.tsx`）按 rAF 合帧，一帧最多提交一次。
  - `runStamps` 按 runs 数组缓存解析后的时间戳。
  - `activityEvents` 对同一组 panes / runs 只算一次。
  - `toolStream` 改为单趟 top-k。
  - `traceQuantities` 改用 Map / Set 索引，去掉 `includes` 和排序里的重复解析。
- **memo 边界缺失**：hover 焦点变化会重渲图纸、装置、产物架、溯源层、遥测和队列。
  - 这些组件改为 `React.memo`，props 只传各自读的投影。例如队列只收 bots / teams / goals / todos，herdr 事件不再让它重渲。
  - 回调改为稳定引用。
  - 30 秒时钟取代每次渲染的 `Date.now()`。
- **溯源卡列表全量渲染**：改为 `VirtualRows` 定高虚拟列表，只渲染视口内的行，滚动按 rAF 合帧。
- **布局（剩余主要成本）**：lane 按最近活动排序，每条事件都会重排。
  - 原来 lane `<g>` 和纸带行按记录 key，重排时 React 在 DOM 里搬整棵子树，每帧约 11ms 的 Layout，导致约 1/3 的运行 p95 落到 33ms。
  - 现在按槽位 key，重排只改属性，DOM 顺序仍是最近在前。
  - 队列、会话栏、舞台容器加 `contain: layout paint`，重排不跨栏传播。
  - Chromium trace 里 Layout 仍与脚本耗时相当（采样窗口内约 1.45s 对 1.46s），是下一步优化的首要目标。
