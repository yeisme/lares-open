# task-board Specification

## Purpose
Define the behavioral contract and invariants for task board in Lares, covering 智能输入与候选; 把 Bot 拖到任务上派发; 任务键位; 按容器宽度自适应.
## Requirements
### Requirement: 智能输入与候选
新建与编辑任务 MUST 共用一个智能输入。输入 `@` 时 MUST 列出「我」、Bot 与小组；输入 `#` 时 MUST 按使用次数列出已有标签，并提供新建当前词的选项；输入 `!` 时 MUST 列出 P0–P3。方向键移动，Enter 或 Tab 选中，Esc MUST 只关闭候选而不关闭编辑器。输入法组字时 MUST NOT 触发选中。

#### Scenario: 用 @ 改负责人
- **WHEN** 用户在编辑器里输入 `@Lead` 并选中「研究小组 Lead Bot」后保存
- **THEN** 待办的负责人改为该 Bot，且不会自动派发

#### Scenario: 多个 @
- **WHEN** 输入里同时有 `@我` 和 `@Lead`
- **THEN** 以最后一个为准

### Requirement: 把 Bot 拖到任务上派发
白板与任务板 MUST 支持把 Bot 或小组拖到任务卡上派发。拖动中可派发的卡 MUST 亮起，不能派发的卡 MUST 标红并在拖影里说明原因；放在不能派发的卡上 MUST NOT 弹出确认。放下后 MUST 走既有的派发确认，派发成功只显示已派发，MUST NOT 显示完成。

#### Scenario: 进行中的卡
- **WHEN** 用户把 Bot 拖到一张进行中的卡上
- **THEN** 卡片标红，拖影写「这条已经在进行中」，松手后没有确认框

### Requirement: 任务键位
焦点不在输入框且没有对话框时，`N` MUST 新建任务，`⌘N` / `Ctrl+N` 在能收到的窗口里同样生效；卡片聚焦时 `E` 或 `Enter` MUST 打开编辑器，`@` `#` `!` MUST 打开编辑器并直接弹出对应候选；`/` MUST 聚焦当前页的搜索框。帮助面板 MUST 列出这组键位。

#### Scenario: Esc 逐层关闭
- **WHEN** 白板上的编辑器开着且候选弹出，用户连按 Esc
- **THEN** 第一次关候选，第二次关编辑器，第三次才收起白板

### Requirement: 按容器宽度自适应
任务板与资产库 MUST 按内容区宽度而不是视口宽度切换分栏。在 390、768、1024、1280 宽时页面 MUST NOT 横向溢出，新建、搜索、筛选、上传、排序与视图切换 MUST 都在视口内。看板列放不下时 MUST 在自己的容器里横向滚动。

#### Scenario: 1024 宽
- **WHEN** 视口为 1024
- **THEN** 任务板左侧目录收成顶部一行，看板列不被挤到小于可读宽度

