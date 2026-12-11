# bots-routing Specification

## Purpose
Define the behavioral contract and invariants for bots routing in Lares, covering 会话地址; 待处理页签; 需要你的入口与返回.
## Requirements
### Requirement: 会话地址
会话页 MUST 用 `#/bots/<kind>/<ref>` 表示当前会话，`pane` 表示右侧页签，`run` 表示要聚焦的运行。切换会话 MUST 产生历史记录，切换页签 MUST 原地替换。旧地址 `?c=<kind>:<ref>` MUST 替换为新地址并保留其它参数。会话头与会话列表 MUST 提供「复制链接」，复制出的地址 MUST 能直接打开同一会话与页签。

#### Scenario: 旧链接
- **WHEN** 用户打开 `#/bots?c=bot:x&pane=info`
- **THEN** 地址变为 `#/bots/bot/x?pane=info`，且不留 `c=`

### Requirement: 待处理页签
会话右栏 MUST 提供「待处理」页签，列出这个 Bot（或编队成员运行）等用户处理的事，并支持就地批准、拒绝（必须写理由）、对账与确认完成。状态不明的条目 MUST 只给「对账」。有待处理时它 MUST 是默认页签；`run` 指向的那条 MUST 标为当前行。

#### Scenario: 从调度台进入
- **WHEN** 用户在调度台点一条编队子运行审批的标题
- **THEN** 打开该编队的会话，右栏为「待处理」，这条审批是当前行，批准后它离开列表

### Requirement: 需要你的入口与返回
调度台收件箱、通知、状态栏里属于某个 Bot 或编队的「需要你」入口 MUST 打开对应会话的待处理页签；没有所属会话的才打开任务回放。回放页返回 MUST 优先退回上一页；直接打开时 MUST 回到该运行所属的 Bot 会话。

#### Scenario: 直接打开回放
- **WHEN** 用户在新标签页直接打开 `#/runs/<ref>` 并点返回
- **THEN** 进入该运行所属 Bot 的会话

