# plane-agents-audit Specification

## Purpose
Define the behavioral contract and invariants for plane agents audit in Lares, covering 提及列表不被裁切; 会话只列 Bot、群聊与 Agent; 人在审计页做方案决策; 页内悬浮助手.
## Requirements
### Requirement: 提及列表不被裁切
输入框的提及、命令列表 MUST 渲染在 body 层级、fixed 定位，并 MUST 完整落在顶部 HUD 以下、视口以内。

#### Scenario: 输入坞内打开 @
- **WHEN** 用户在顶栏 Agent 输入坞里输入 `@`
- **THEN** 候选列表完整可见，不被顶栏或卡片裁切

### Requirement: 会话只列 Bot、群聊与 Agent
会话侧栏 MUST 只产生 `bot`、`team`、`agent` 三类行；Agent 行 MUST 显示调度者，缺字段时显示「来源未知」而不是猜测；终端与工作树 MUST 只出现在对应 Agent 的「工作区」页签。

#### Scenario: Herdr 窗格归属
- **WHEN** 快照里有挂在某个 Run 上的 Herdr 窗格
- **THEN** 会话列表没有终端行，该 Agent 的「工作区」页签能看到它

### Requirement: 人在审计页做方案决策
`#/audit` MUST 列出待决策的方案与 Run 审批；驳回与要求修改 MUST 填写理由；`unknown` 项 MUST 只提供「去对账」，MUST NOT 提供重试；能力未声明时 MUST 显示「后端未提供」且不显示动作。

#### Scenario: 驳回需要理由
- **WHEN** 用户点驳回但没填理由
- **THEN** 提交按钮不可用

#### Scenario: 决策不推导完成
- **WHEN** 用户采纳一个方案
- **THEN** 页面不会把相关 Run 或 Goal 显示为已完成

### Requirement: 页内悬浮助手
除 `/bots` 外，每个页面 MUST 在主区域显示可拖动、吸附四角的助手球；位置与尺寸 MUST 只存本机 UI 偏好。

#### Scenario: 刷新后位置保留
- **WHEN** 用户把助手拖到左下角并刷新
- **THEN** 助手仍在左下角

### Requirement: 待办标签
待办 MUST 显示标签芯片，并支持快速添加语法 `#标签 !p1 @Bot 明天`；`todo_tags` 未声明时 MUST 隐藏标签编辑，只读显示已有标签。

#### Scenario: 快速添加
- **WHEN** 用户输入 `写周报 #研究 !p1 明天` 并提交
- **THEN** 新待办标题为「写周报」，标签为「研究」，优先级 p1，截止日为明天

