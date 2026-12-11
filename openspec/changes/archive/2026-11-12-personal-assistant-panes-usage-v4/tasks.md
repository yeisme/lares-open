## 1. 实现
- [x] 1.1 `SidePane` 外壳列与覆盖层、`?side=` 解析与历史规则、`PaneChrome`、登记表（run / todo / asset）
- [x] 1.2 `RunReplayView` 紧凑版；所有回放入口改开边栏；Bot 页开边栏时收起检查器；资产窄屏预览走边栏
- [x] 1.3 删除白板，新增 `QuickBoard` 浮窗（拖动、改大小、记住、铺满、窄屏整宽），原入口改指向它
- [x] 1.4 `DueDatePicker` 与日期计算；编辑器、新建表单、卡片与列表行就地改截止
- [x] 1.5 共享右键菜单（含二级菜单与删除确认），看板、列表、浮窗接入；`Shift+F10` / 菜单键
- [x] 1.6 Markdown 说明：编辑 / 预览、工具栏与快捷键、列表续项、任务清单解析、卡片摘要
- [x] 1.7 任务详情边栏：就地改优先级 / 截止 / 标签，未知状态只读
- [x] 1.8 用量与路由合同、mock 账本与策略、审计「用量与花费」「路由」分区、后端交接文档
- [x] 1.9 `PageBar`；资产库控件上提；调度台与审计顶栏；导航收窄到 56px
- [x] 1.10 `AgentStatusMark` 与 `orbit` / `breathe` / `shimmer` 动效；`BotAvatar` 共用；调度台运行行、收件箱分组、状态条

## 2. 验证
- [x] 2.1 e2e：side-pane、quickboard、task-detail、audit-usage、agent-status，以及 dispatch / shell-hud / assets / responsive / bots-routing / todos / todo-kanban 回归
- [x] 2.2 单测：side-pane 解析与历史、日期计算、Markdown 编辑与解析、右键菜单内容、用量汇总、状态表
- [x] 2.3 typecheck、lint、全量 verify
- [x] 2.4 28878 用新 dist 重启并只读检查
