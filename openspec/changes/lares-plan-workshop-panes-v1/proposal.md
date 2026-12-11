# Lares Plan、工作菜单与自由 Pane 契约 v1

## Why

Lares 需要把计划模式、工作导航和工坊布局演进为可独立消费的增量能力。控制面、Web 和桌面端必须共享同一份状态、能力位和布局迁移语义。

## What changes

- M1 冻结 assistant.agent_plan.v1、计划生命周期、决策提交、批准、修订、取消和多 CLI 适配能力。
- M2 冻结 work_submenu_v1，让工作二级菜单、工坊计划镜头和旧路由保持兼容。
- M3 冻结 freeform_panes_v1，使用零依赖递归二叉树、5 向落点、浮窗和旧 PersistedPaneLayout 无损迁移。

## Compatibility

所有能力位均为可选增量字段。旧 /goal、旧 pane 偏好、未知能力和未知状态继续 fail-closed。计划正文与摘要拒绝宿主机绝对路径，布局操作不可变且比例限制在 0.15 到 0.85。

## Non-goals

本 change 不修改 server、apps、node 或 desktop 的实现，不引入外部依赖，不改变既有能力位含义。
