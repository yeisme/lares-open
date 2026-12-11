## ADDED Requirements

### Requirement: herdr 会话 SHALL 默认以原生结构化视图呈现

成员详情页 SHALL 提供 herdr 原生会话视图并默认打开，按 pane → agent → turn → label 层级展示控制面投影（`HerdrAgentProjectionItem`、`FleetThread`）的事实：pane 的 `state`、`last_seen_at`、`workspace_ref`；agent 的 `agent_ref`、`controller_owner`、`resume_capability`；turn 时间线；label。缺失的字段 MUST 不渲染或显示「未接入」，`null` MUST 不渲染成 0。

#### Scenario: 有结构化回合

- **WHEN** pane 的 `transcript_available` 为 true
- **THEN** 视图 SHALL 按时间倒序列出回合（发起方、摘要、工具调用数、耗时）
- **AND** 选中的回合 SHALL 只用中性底色标识，不画彩色竖条

#### Scenario: 降级——回合未接入

- **WHEN** `transcript_available` 为 false 或缺省
- **THEN** 回合区 SHALL 显示「回合记录未接入」，并保留 pane 与 agent 的事实
- **AND** SHALL 不生成占位回合

#### Scenario: 降级——投影不可用

- **WHEN** 控制面未声明 `herdr_projection`
- **THEN** 原生视图 tab SHALL 隐藏，只保留既有会话与终端入口

### Requirement: TUI SHALL 只作为原生视图里的逃生口

TUI 终端 SHALL 只在 `pty_available` 为 true 时以「打开终端」按钮出现，并以抽屉形式打开；关闭抽屉 MUST 关闭终端连接。原生视图 MUST 不被 TUI 整页替换。

#### Scenario: 打开逃生口

- **WHEN** 用户在原生视图点「打开终端」
- **THEN** 右侧 / 底部 SHALL 弹出终端抽屉，原生视图仍可见

#### Scenario: 降级——无 PTY

- **WHEN** `pty_available` 为 false
- **THEN** 「打开终端」按钮 SHALL 不渲染，并在 agent 卡注明「此会话不提供终端」

### Requirement: 提问卡与接管 SHALL 在原生视图里完成并走控制面

`pending_question` SHALL 在原生视图里以选项按钮展示并可直接回答；接管（变更 `controller_owner`）MUST 走控制面命令并要求二次确认，按钮在 `resume_capability !== 'available'` 时 MUST 置灰并说明原因。

#### Scenario: 回答提问卡

- **WHEN** agent 有 `pending_question` 且用户点选一个选项
- **THEN** SHALL 通过控制面写入回答，成功前按钮显示「提交中」，不做乐观更新

#### Scenario: 不可接管

- **WHEN** `resume_capability` 为 `blocked`
- **THEN** 「接管」按钮 SHALL 置灰并显示「控制面不允许接管：被其他控制者持有」

#### Scenario: 事件丢失

- **WHEN** `events_lost` 为 true
- **THEN** agent 卡 SHALL 显示「事件已丢失 · 等待对账」与唯一的「对账」按钮

### Requirement: 回合 SHALL 以 graph-thread 呈现并支持分叉与重跑

原生视图 SHALL 在顶部显示目标横幅（目标 / 回合 / 状态 / 还差什么），回合以带轨道的线程呈现；已完成且有检查点的回合 SHALL 提供「从此回合分叉」「从这里重跑」，进行中回合 SHALL 提供「中断」。分叉 MUST 作为缩进的支线保留，不覆盖主线。

#### Scenario: 从检查点分叉

- **WHEN** 用户在检查点 cp_14 的回合上选择「从此回合分叉」并修改输入
- **THEN** 时间线 SHALL 显示一条虚线支线「分叉 · 只看 B2B 用户 · 由你从 cp_14 分出」，主线回合 SHALL 不变，并提供「对比主线」

#### Scenario: 降级——无检查点

- **WHEN** 控制面未声明该回合的检查点
- **THEN** 分叉与重跑按钮 SHALL 不显示，SHALL 不伪造检查点
