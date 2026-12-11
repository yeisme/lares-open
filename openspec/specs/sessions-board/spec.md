# sessions-board Specification

## Purpose
Define the behavioral contract and invariants for sessions board in Lares, covering 会话列表按需要你的程度分区; 时间线折叠步骤但不吞掉要处理的事; 待办列内排序只改顺序; 拖到 Bot 或团队派发需轻确认且不显示完成.
## Requirements
### Requirement: 会话列表按需要你的程度分区
Bots 页左栏 MUST 把 Bot、团队、Run、Herdr pane、工作树统一列为会话，并按「置顶 / 需要你 / 进行中 / 已暂缓 / 已处理」分区；「处理」「暂缓」MUST 经控制面 triage 写入并提供撤销。状态胶囊 MUST NOT 把 Bot queued 或 Herdr working 显示为完成。

#### Scenario: 处理后撤销
- **WHEN** 用户把一个会话标为已处理，再按 ⌘Z
- **THEN** 会话回到原分区

### Requirement: 时间线折叠步骤但不吞掉要处理的事
连续的 Run / 命令步骤 MUST 折叠成「执行了 N 步…」；打开会话之后才出现的步骤组 MUST 默认展开；批准、提问与错误 MUST 始终可见；状态为 unknown / reconcile_required 的项 MUST NOT 出现普通重试或恢复按钮。

#### Scenario: 刚确认的命令
- **WHEN** 用户确认执行一条危险命令
- **THEN** 命令结果出现在默认展开的步骤组里

### Requirement: 待办列内排序只改顺序
看板与白板的列内拖动 MUST 只写 `rank`，MUST NOT 改变状态、负责人或目标；跨列拖动 MUST 只执行该泳道对应的合法动作，没有合法动作时 MUST 给出原因并回弹。

#### Scenario: 白板同列换位
- **WHEN** 用户在白板「待开始」列把第二张卡拖到第一张上方
- **THEN** 它成为该列第一张，状态仍是待开始

### Requirement: 拖到 Bot 或团队派发需轻确认且不显示完成
任务卡拖到 `data-bot-drop` 落点（值为 `<bot_ref>` 或 `team:<team_ref>`）时 MUST 先弹确认；确认后 MUST 指派并派发，卡片 MUST 只显示「已派发」及之后的运行状态，MUST NOT 显示完成；便签、unknown、进行中或已结束的待办 MUST 被拒绝并说明原因。

#### Scenario: 拖到 Bots 页侧栏的 Bot 行
- **WHEN** 用户把白板上的待开始任务拖到 Bots 页侧栏某 Bot 行并确认
- **THEN** 任务显示「已派发」，不出现「完成」

#### Scenario: 看板拖动时底部浮出派发坞
- **WHEN** 用户在任务板看板上拖动卡片（顶部头像条可能已滚出视口）
- **THEN** 底部 MUST 浮出包含全部 Bot 与未归档团队的派发坞；放到团队上并确认后，任务指派给该团队并显示「已派发」，不出现「完成」；松手后派发坞消失

