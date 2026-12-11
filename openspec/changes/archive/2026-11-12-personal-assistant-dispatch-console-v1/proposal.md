# Personal Assistant 调度台：取代 Agent 基地

## Why

用户反馈（2026-11-09）：「基地页面根本没什么用，根本无法提高开发或者调度管理效率……将历史都清理了，其它都不要了」。

从 v1 到 v9，基地反复换皮：等距 3D、剖面小楼、HD-2D 街区、3D 办公室。每一版都在回答「Bot 看起来在干什么」，却没有回答调度时真正要问的四件事：

1. 现在哪些事在等我？
2. 谁在干活？
3. 谁卡住了？
4. 下一件活派给谁？

要回答这些问题，用户得先在场景里找到小人、点开卡片，再跳到别的页面去操作。

## What Changes

- **新增 `#/dispatch` 调度台，作为首页**：
  - 四个计数（等你处理 / 运行中 / 可能卡住 / 空闲可派），点一下就是筛选（`?show=`）。
  - 收件箱按紧急程度排：运行审批 → 动作意图 → 方案 → 对账 → 24 小时内失败 → 待你确认交付。每行一个就地动作。
  - 运行中：10 分钟没更新标「可能卡住」，可以停止（先确认）。
  - 最近结束：只写「本次结束」。
  - 待派发队列：自动推荐 Bot，一键派发。
  - Bot 负载：点一个 Bot 只看它的事（`?bot=`）。可派的 Bot 行是拖放落点。
- **删除基地全部代码**：`pages/base`、three.js / SVG 舞台、角色工坊、GLB 导入导出、`game/bus.ts`、办公室图标与世界配色 token、`cameraBookmarks` / `seatOverrides` / `sceneProps` / `baseLook` 偏好、`agent-monitor` 中只为舞台服务的模型。
- **删除历史**：
  - 删除只关于基地的 OpenSpec 变更：`agent-base-v1/v2`、`agent-monitor-v1`、`studio-polish-v4`、`base-3d-assets-v5`、`base-hd2d-v8`、`base-office-v9`。
  - 从 `workspace-v3`、`plane-agents-audit-v7` 中移除基地需求。
  - 删除 Blender 建模指南。
  - 备份在仓库外，不进入版本库。
- **路由**：`#/base`、未知路由 → `#/dispatch`；`#/runs` → `#/dispatch?show=live`。
- **资产库**：「在基地中定位」改为「看产出它的回放」。

## Impact

- `apps/web`：新增 `pages/dispatch/`；删除 `pages/base/`；外壳导航、命令面板、快捷栏（新增 `inbox` / `stale` 槽位）、BootSplash 文案；e2e 改为调度台。
- `packages/client-core`、`packages/ui-kit`：删除舞台相关偏好、类型与图标。
- 合同与后端不变：写入全部复用 `useWorkbench()` 已有动作（审批、对账、待办完成、停止、派发）。
