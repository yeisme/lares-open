# 设计：Lares Agent 驾驶舱 v1

## 1. 意图与投影分离

所有写入（审批、转向、叫停、派生分支、记忆纠正、检查点回滚）都走既有 Workbench / Office 接口，结果以控制面返回为准，不做乐观更新。画面只来自投影：事件归约出的 `CockpitState`。

```mermaid
flowchart LR
  SSE[live SSE] --> BUS[assistant-event-bus]
  MOCK[mock 环境事件] --> BUS
  BUS --> STORE[cockpit-store<br/>只物化活动线程]
  HIST[listRunEvents 历史] -->|hydrate| STORE
  SNAP[UiSnapshot] -->|reconcile 快照赢| STORE
  STORE --> VIEW[CockpitPage]
  VIEW -->|意图| API[Workbench / Office 既有接口]
  API --> SNAP
```

## 2. 事件归一与线程范围

- `normalizeAssistantEvent`：只保留元数据，包括 kind、runRef、teamRef、targetRunRef、语义（检索 / 推理 / 工具 / 交接 / 写作）和标题。未知 `event_type` 返回 `null`，不当成完成。
- `eventInScope`：事件要么带本线程的 run_ref，要么带 team_ref，要么是 `stream.reset`。没有关联信息的事件一律丢弃，不靠猜。
- 刚派生、还没进快照的子 Run 会通过投影节点临时并入范围。

## 3. 状态机与 TTL

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> flow: tool.started / handoff
  flow --> merge: subagent.settled（高光 COCKPIT_MERGE_GLOW_MS）
  merge --> flow: 高光截止
  flow --> stuck: blocked / waiting / 待审批
  stuck --> flow: 审批已决 / 状态恢复
  flow --> idle: 无活动
  state stale <<choice>>
  flow --> stale: stream.reset / cursor_expired
  stale --> flow: 快照对账
```

- 每个节点活动和每次胶囊飞行都带 `deadline`。`tickCockpit` 到期即清理，所以网络抖动或丢事件时动画也不会卡在半路。
- store 不跑常驻 rAF，只在最近的截止时刻排一次 `setTimeout`。页面隐藏时不排，回到前台立刻 tick 一次。
- Canvas 只在有动效且没有开启减少动效时跑 rAF。

## 4. 渲染

- **布局**：Canvas2D 按层画。Bot 锚点在 0 层，根 Run 在 1 层，子 Run 跟着实际父节点逐层往下。行距有上限并整体居中，同层按父节点 x 的重心排序。
- **颜色**：从 CSS 变量 `--color-agent-*` 读取，主题切换时由 MutationObserver 重新读取。不写 hex。
- **DOM 覆盖层**：每个节点对应一个 `<button>`，负责焦点、读屏和测试；画布本身 `aria-hidden`。
- **降级**：超过 60 个节点时降级为 `LayeredTopology`。

## 5. 时间轴与回滚

- **帧**：每条归一事件一帧。拖动或按 `[` `]` 逐帧回看，`diffFrame` 给出前后状态和新增成果。
- **回滚**：第一次调用 `restore(checkpointRef)` 不带 digest。控制面返回 `needs_confirmation` 时，把它给出的说明展示给用户；用户确认后再带 `confirmDigest` 调用。

## 6. 失败恢复

| 情况 | 行为 |
| --- | --- |
| `stream.reset` / `cursor_expired` | 标记 `stale`，清空瞬时动效，等快照对账 |
| 转向 / 叫停失败 | 逐条显示结果，不自动重发；`unknown` 提示稍后对账 |
| 记忆 `revision_conflict` | 提示刷新，不覆盖 |
| 控制面不可达且未开 mock | 外壳整体 fail-closed，不回退到演示数据 |

## 7. 数据边界

- 驾驶舱不落库，只在本机偏好里存 `cockpitAutonomy` 和 `cockpitMuted`。
- 事件里不带正文。观察者事实区对脱敏记忆只显示预览，并且不能就地编辑。
