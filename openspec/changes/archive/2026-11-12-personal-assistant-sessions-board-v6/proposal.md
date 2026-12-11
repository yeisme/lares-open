# Personal Assistant v6：流畅度、T3 式会话可视化、资产引用与 Bot 管理打磨、待办看板泳道、白板拖到 Bot 派发

## Why

> 基地（3D / 2.5D）已在 `personal-assistant-dispatch-console-v1` 中由调度台取代，相关代码、测试与说明均已删除；本文只保留仍然有效的部分。

v5 之后用户反馈：资产引用和 Bots 管理不够完善；Bots 页要支持会话可视化（不只是 Bot，参考 T3 Code）；待办要有看板、泳道；白板待办要能管理，并且能直接拖到 Bot 上派发。

## What Changes

- **会话可视化**：左栏按「置顶 / 需要你 / 进行中 / 已暂缓 / 已处理」列出 Bot、团队、Run、Herdr pane、工作树；处理 / 暂缓走控制面 triage 并可撤销；时间线把连续步骤折叠成「执行了 N 步…」（打开会话后才出现的步骤默认展开），检查点 diff 摘要、密度切换、轮次小地图；右栏「步骤 / 改动 / 成果 / 终端」。
- **资产引用**：附件芯片、悬停预览、多选选择器（最近使用、分组、预览）、拖入上传、消息附件网格与不可用占位。
- **待办看板**：列 = 状态、泳道 = 负责人 / 优先级 / 目标 / 截止；跨列改状态、跨泳道改派 / 改优先级、列内排序写 `rank`；乐观更新与回滚。
- **白板**：泳道可折叠；同格拖动改顺序（写 `rank`）。
- **拖到 Bot 派发**：白板与看板的任务卡可拖到任何 `data-bot-drop` 落点（白板头像条、看板头像条、Bots 页侧栏的 Bot 与团队行、会话头像），轻确认后派发。

## Impact

- 消费控制面能力 `herdr_core`、`worktrees`、`checkpoints`、`attention_triage`；未声明时对应入口不出现。
- 待办 `rank` 由后端 `personal-assistant-runtime-todo-connectors-v1` 1.6 提供。
- 新增本机偏好 `timelineDensity`、`sessionPins`、`recentAssetRefs`（只存非敏感 UI 偏好与 `art_` 引用）。
- 不改变「派发 / queued ≠ 完成」「unknown 只对账」等既有不变量。
