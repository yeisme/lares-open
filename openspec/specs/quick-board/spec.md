# quick-board Specification

## Purpose
Define the behavioral contract and invariants for quick board in Lares, covering 任务看板快捷浮窗取代白板; 浮窗的移动与记忆; 浮窗里派发仍要确认.
## Requirements
### Requirement: 任务看板快捷浮窗取代白板
原白板 MUST 移除（含便签与自由模式）。`` ` `` / `B`、顶栏按钮、快捷栏与命令面板 MUST 打开「任务看板」浮窗；浮窗内 MUST 使用与任务板相同的看板与 Bot 横条，并提供今日 / 逾期 / 待确认计数、搜索、泳道、新任务与「在任务页打开看板」。

#### Scenario: 打开与去任务页
- **WHEN** 用户按 `B` 打开浮窗后点「在任务页打开看板」
- **THEN** 浮窗收起，进入任务板的看板视图

### Requirement: 浮窗的移动与记忆
浮窗 MUST 可拖动标题栏移动、拖边角改大小，位置与尺寸 MUST 作为 UI 偏好保存并在刷新后恢复；窄于 820px 时 MUST 变成整宽面板且不横向溢出。

#### Scenario: 刷新后位置保留
- **WHEN** 用户拖动并缩小浮窗后刷新页面再打开
- **THEN** 浮窗出现在相同位置、相同大小

### Requirement: 浮窗里派发仍要确认
把 Bot 拖到卡片或把卡片拖到 Bot 上 MUST 走既有派发确认，取消 MUST NOT 派发；派发成功 MUST NOT 显示为完成。

#### Scenario: 取消派发
- **WHEN** 用户把 Bot 拖到卡片上，在确认框点取消
- **THEN** 没有产生运行，卡片不变

