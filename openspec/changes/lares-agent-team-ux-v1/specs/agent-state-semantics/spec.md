## ADDED Requirements

### Requirement: Agent 状态 SHALL 使用统一语义与文案

所有展示 Run / Agent / pane 状态的界面（编排看板、成员详情、herdr 原生视图、悬浮球状态环、顶栏「要你处理」）SHALL 使用同一套状态与文案：排队中、运行中、等你（审批 / 提问）、可能已失联 · 等待对账（stale）、事件已丢失 · 等待对账（lost）、状态不明 · 等待对账（unknown）、已完成、失败。状态色 MUST 使用既有 `agent-*` token，MUST 不使用橙色强调。

#### Scenario: 同一 Run 在多处一致

- **WHEN** 同一 Run 处于 stale
- **THEN** 看板卡片、成员详情与悬浮球状态环 SHALL 同时显示 stale 文案与 `agent-lost` 色

#### Scenario: 降级——未知状态值

- **WHEN** 控制面返回本端未知的状态值
- **THEN** SHALL 归为「状态不明 · 等待对账」，SHALL 不猜测为运行中

### Requirement: 陈旧、失联与不明状态 SHALL 只给对账

当状态为 stale、lost 或 unknown 时，界面 MUST 只提供「对账」一个动作，MUST 不提供「重试」「继续」「强制完成」；对账 SHALL 调用控制面对账命令并按其结论落到 running、done、failed 或 unknown。只有控制面确认 failed 后才 SHALL 出现「重试」，且重试 MUST 产生新的 Run 并使用幂等键。

#### Scenario: 陈旧 Run

- **WHEN** 一个 thinking 状态的 Run 最后活动在 11 天前
- **THEN** 卡片 SHALL 显示「可能已失联 · 等待对账」与「已 11 天无活动」，只有「对账」按钮
- **AND** SHALL 不显示「正在想」

#### Scenario: 对账后确认失败

- **WHEN** 对账结论为 failed
- **THEN** 卡片 SHALL 显示失败原因，并出现「重试（新建 Run）」按钮

#### Scenario: 对账也拿不到事实

- **WHEN** 对账命令返回 unknown
- **THEN** 卡片 SHALL 保持「状态不明 · 等待对账」，并显示上次对账时间，仍只给「对账」

### Requirement: 等你状态 SHALL 汇总到一个入口

所有「等你」项（审批、提问卡、对账）SHALL 汇总到顶栏「要你处理」计数与审批对账队列；计数 MUST 只统计控制面返回的条目，计数不可得时 MUST 显示「—」而不是 0。

#### Scenario: 计数不可得

- **WHEN** 快照还没加载
- **THEN** 顶栏计数 SHALL 显示「—」，悬停提示「还没拿到控制面快照」
