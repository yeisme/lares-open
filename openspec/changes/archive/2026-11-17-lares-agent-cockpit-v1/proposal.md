# Lares Agent 驾驶舱 v1（`#/cockpit/:thread?`）

## Why

长任务跑起来以后，用户只能在对话框里干等，或者去「工作」里一条条翻 Run 回放：

- 看不见多个 Agent 之间谁把活交给了谁、谁卡住了；
- 出了问题也找不到一个地方能当场接管。

参照两类产品各取一半：

- **工程确定性**（T3 Code 一类）：线程隔离、事件溯源、检查点回滚、分级权限。
- **空间感反馈**（CrommaCode 一类）：工具调用映射成看得见的动作、观察者文档、协作簇。

把两者合进一个页面，消除「黑盒等待」，同时保留排障和接管所需的信息密度。

## What Changes

1. **新路由 `#/cockpit/:thread?`**，挂在「Agent 调度」场景下，导航点亮 `agents`。线程键是 `team:<ref>` 或 `bot:<ref>`。不带线程时落到进行中 Run 最多的线程，并改写地址。
2. **纯核心 `packages/client-core`**，不依赖 React：
   - `cockpit-events.ts`：把 `AssistantEvent` 和历史 Run 事件归一成只含元数据的 `CockpitEvent`。未知事件直接丢弃。
   - `cockpit-state.ts`：归约、TTL 截止、快照对账、时间轴帧与差异。
   - `cockpit-autonomy.ts`：四档自主权与 `requiresPrompt`。
3. **页面 `apps/web/src/pages/cockpit/`**：
   - 左：舰队栏，含线程列表、节点心跳与上下文占比（未知显示 `—`，不显示 0）。
   - 中：四种舞台模式，即空间协作（Canvas2D + DOM 覆盖层）、成果画布（复用 `AdaptivePaneDeck`）、因果拓扑、沙盒竞技场；另有中央审批卡和接管栏。
   - 右：观察者记忆面板。
   - 底：事件溯源时间轴，可逐帧看前后差异，检查点回滚需二次确认。
4. **事件总线 `lib/assistant-event-bus.ts`**：live SSE 和 mock 环境事件走同一路发布，驾驶舱按线程订阅。
5. **微声场**：`ui-kit/sfx` 新增 `handoff` / `merge` / `stuck` 三个合成音。受全局提示音开关、驾驶舱静音和页面可见性约束。
6. **mock 场景 `content_studio`**：短剧工作室按固定剧本推进检索、推理、写作、交接和子任务合流，并带一条待审批。
7. **入口**：会话头栏「更多」菜单和 Run 抽屉各加一个「在驾驶舱打开」。

## 对执行脊柱 Non-Goal 的例外记录

`lares-execution-spine-v1` 的 Non-Goal 第 1 条写的是「事件可视化只进『工作』场景的 Run 回放和时间线」。本 change 把事件可视化扩展到驾驶舱，**作为一次显式例外**，边界如下：

- 仍然**不做**游戏化、像素角色、虚拟办公室、小镇或精灵图。`#/stage` 保持冻结，不改动。
- 拓扑只画节点、连线、语义微图标和上下文胶囊。所有动效都有截止时间，减少动效偏好下全部关闭。
- 驾驶舱只消费投影，不持有 canonical state，不新增后端契约。

## 自主权的诚实映射

四档（`step_review` / `auto_routine` / `policy_managed` / `full`）只是本机偏好，决定「哪些审批在中央当面弹出」：

- 界面**从不代你点批准**。
- Run 审批目前不带风险档位，**未知档位在任何档位都当面审**。
- `full` 的文案写明「控制面最多豁免 Tier ≤ 1；Tier ≥ 2 与档位未知的永远当面审批」，不夸大。

## 只在演示模式存在的模块（fail-closed）

以下模块控制面目前没有契约，只在 `?mode=mock` 给演示数据。live 模式显示「未接入」，绝不编造：

| 模块 | live 行为 |
| --- | --- |
| 观察者：目标 / 假设 / 情绪风险 | 显示「未接入」；事实区照常读控制面记忆 |
| 沙盒竞技场：策略对比与合并 | 显示「合并未接入」；只提供真实的「派生分支」（`spawnSubagent`，需能力开关） |
| 访客展示 `?view=guest` | 只是本机只读视图，不开放公网入口 |

## Non-Goals

- 不新增后端接口或合同字段，不改 `server/`。
- 不引入新依赖（禁止 dnd-kit / Monaco / CodeMirror / xterm / TipTap / Yjs / TanStack / Redux）。
- 不开放公网访客链接。
- 不修改 `#/stage`。

## Owners

| 范围 | owner |
| --- | --- |
| 纯核心与页面 | `agent/lares`（`packages/client-core`、`apps/web`） |
| mock 场景 | `agent/lares/原 BFF 客户端` |

## Compatibility & Rollback

- **兼容性**：新增路由和偏好字段 `cockpitAutonomy` / `cockpitMuted` 都可选，旧偏好会被清洗成默认值。`SoundName` 只增不改。
- **回滚**：删除 `App.tsx` 中的路由、`scenes.ts` 中的 `/cockpit` 和两个入口即可。偏好里多出的两个键无害。
