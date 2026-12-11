# workspace-surfaces Specification

## Purpose
Define the behavioral contract and invariants for workspace surfaces in Lares, covering 同一时刻只有一个 Agent 输入入口; 工作进度只读且不推导目标完成; 资产库的筛选与偏好只存非敏感值.
## Requirements
### Requirement: 同一时刻只有一个 Agent 输入入口
外壳 MUST NOT 在页面已有输入框时再显示悬浮指令条；底部栏的 Agent 段 MUST 原地展开成贴着底部栏的输入坞，而不是覆盖在页面内容上。

#### Scenario: 在会话页按 ⌘J
- **WHEN** 用户在 `#/bots` 按 ⌘J
- **THEN** 焦点进入页面输入框，底部栏不出现第二个输入框

### Requirement: 工作进度只读且不推导目标完成
工作视图 MUST 只投影快照中的 Run、步骤与 Bot 状态；MUST NOT 因 Bot queued、Run 终态或步骤走完而把 Goal 显示为已完成；`unknown` 与 `reconcile_required` 只给对账入口。

#### Scenario: 某 Bot 的 Run 刚结束
- **WHEN** Run 变为 `completed`
- **THEN** 工作视图显示「本次结束」，目标进度不变

### Requirement: 资产库的筛选与偏好只存非敏感值
资产库的目录展开、栏宽、视图模式 MAY 存进本机 UI 偏好；搜索词、选中项与资产内容 MUST NOT 写入 Web Storage。右键菜单里不可用的动作 MUST 显示原因。

#### Scenario: 锁屏时打开资产库
- **WHEN** 锁屏保护开启
- **THEN** 预览区遮蔽正文与缩略图

