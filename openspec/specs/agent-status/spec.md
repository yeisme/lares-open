# agent-status Specification

## Purpose
Define the behavioral contract and invariants for agent status in Lares, covering 一张表管 Agent 状态的样子; 调度台的工作动效.
## Requirements
### Requirement: 一张表管 Agent 状态的样子
Agent 状态 MUST 由同一张表决定形状、颜色、动效与文字，会话侧栏、调度台、Bot 横条与检查器 MUST 一致：工作中为转动的弧，等你处理为呼吸光晕，排队为静态时钟，阻塞为静态标记，失联 / 未知为虚线环且不动，结束只弹一次勾。排队、失联、未知 MUST NOT 有表示进展的动效；结束 MUST NOT 表述为目标完成。开启减少动效时 MUST 停止所有循环动效，形状与文字仍能区分状态。

#### Scenario: 排队不是工作中
- **WHEN** 一个 Bot 处于排队
- **THEN** 显示静态时钟与「排队中」，没有转动或流光

### Requirement: 调度台的工作动效
运行行 MUST 带状态标记；运行没有进度数据时 MUST 用不确定的流光条而不是假进度。点运行行 MUST 在右侧边栏打开回放。收件箱 MUST 按原因分组，右栏顶部 MUST 有可点击筛选的状态条。

#### Scenario: 卡住的运行
- **WHEN** 一个运行长时间没有动静
- **THEN** 状态标记静止并标注「可能卡住」

