# task-editing Specification

## Purpose
Define the behavioral contract and invariants for task editing in Lares, covering 截止日期选择器; 共享右键菜单; Markdown 说明; 任务详情边栏.
## Requirements
### Requirement: 截止日期选择器
任务的截止 MUST 用日期选择器编辑：快捷项（今天、明天、本周五、下周一、清除）、可用方向键 / PageUp / PageDown / Enter / Esc 操作的月历、常用时刻与时刻输入。快捷项默认 18:00，已有钟点 MUST 保留。卡片与列表行上的截止标记 MUST 可就地打开选择器；状态不明、已完成或已取消的任务 MUST 只读。

#### Scenario: 键盘挪一天
- **WHEN** 用户打开选择器，聚焦当前日期后按 → 再按 Enter
- **THEN** 截止改为后一天的同一时刻

### Requirement: 共享右键菜单
看板卡、列表行与任务看板浮窗 MUST 共用一份任务菜单：打开详情、编辑、可用动作、派给、优先级、截止、移到、复制链接、打开运行、删除。右键、`Shift+F10` 与菜单键 MUST 都能打开。删除 MUST 先确认，进行中的任务 MUST NOT 可删。状态不明 / 需对账的任务 MUST 只给「打开详情」「对账」（与「打开运行」），MUST NOT 出现重试或改状态。

#### Scenario: 状态不明
- **WHEN** 用户右键一条状态不明的任务
- **THEN** 菜单只有打开详情与对账

### Requirement: Markdown 说明
任务说明 MUST 支持 Markdown 编辑与预览：工具栏插入粗体、斜体、列表、清单、代码、链接，`⌘B` / `⌘I` 生效，列表里回车续项、空项回车退出列表；任务清单 `- [ ]` / `- [x]` MUST 只读渲染。卡片与列表行 MUST 只显示去掉记号的摘要，被遮蔽的说明 MUST 显示遮蔽提示。

#### Scenario: 清单摘要
- **WHEN** 说明为两项清单加一段粗体并保存
- **THEN** 卡片摘要显示「☐ 拉数据 ☐ 写结论 文字」

### Requirement: 任务详情边栏
点任务标题或聚焦卡片按 `O` MUST 在右侧边栏打开任务详情，地址带 `side=todo:<ref>`；详情 MUST 可就地改优先级、截止与标签，状态不明的任务 MUST 只读。

#### Scenario: 就地改优先级
- **WHEN** 用户在详情边栏把优先级改成 P1
- **THEN** 看板卡片同步显示 P1

