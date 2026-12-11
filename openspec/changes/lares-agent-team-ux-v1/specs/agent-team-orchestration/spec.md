## ADDED Requirements

### Requirement: 编队页 SHALL 以编排看板呈现角色、并发与容量

编队页 SHALL 以看板呈现：泳道按成员角色（lead、worker、reviewer、observer）分组，泳道 SHALL 按活跃度排序且只为有卡片的角色开列、列宽随卡片数伸缩，没有活跃 Run 的角色 MUST 折叠成一行（如「Observer · 剧本助手 · 0/1 在跑 · 上限未接入」），泳道头 MUST 显示该角色的活跃 Run 数与并发上限（`active / max`），编队头 MUST 显示 `policy.max_concurrent_runs`、`usage.active_runs`、`budget_units` 与 `usage.budget_used`。卡片是 Run 或任务，显示负责成员、状态、依赖数与最后活动时间。

#### Scenario: 并发已满

- **WHEN** `usage.active_runs` 等于 `policy.max_concurrent_runs`
- **THEN** 编队头 SHALL 显示可读的文字徽章「满载」与大号数字「3 / 3」（反色中性徽章，不用橙色），新派活按钮 SHALL 置灰并在旁边说明「等一个 Run 结束后再派」

#### Scenario: 预算色阶

- **WHEN** `usage.budget_used / policy.budget_units` 分别处于 <70%、70–100%、>100%
- **THEN** 编队头与编队名册 SHALL 分别显示徽章「正常 · N%」（中性）、「接近上限 N%」（`warning` 色）、「超支 used/units」（`destructive` 实底），SHALL 不只靠进度条长度表达

#### Scenario: 空角色折叠

- **WHEN** 某角色没有活跃 Run，只有待对账条目
- **THEN** 该角色 SHALL 折叠成一行并链接到「要你处理」，SHALL 不渲染为一整列空泳道

#### Scenario: 降级——字段缺失

- **WHEN** 控制面未返回成员级并发或能力标签
- **THEN** 对应位置 SHALL 显示「未接入」，SHALL 不显示 0 或默认值

#### Scenario: 窄屏

- **WHEN** 视口宽 390
- **THEN** 泳道 SHALL 纵向堆叠成可折叠分组，页面 SHALL 无横向滚动

### Requirement: 依赖与交接 SHALL 可见且可追溯

卡片 MUST 显示上游依赖（被谁阻塞）与下游（阻塞谁）；交接（handoff）SHALL 以「从 A 交给 B · 原因 · 时间」记录在卡片时间线上，交接动作 MUST 走控制面命令。

#### Scenario: 被依赖阻塞

- **WHEN** 卡片的上游 Run 未完成
- **THEN** 卡片 SHALL 标注「等上游：调研摘要（Codex · 研究员）」，并能一键跳到上游卡

#### Scenario: 降级——依赖边未接入

- **WHEN** 控制面未提供依赖边
- **THEN** 依赖区 SHALL 隐藏，并在编队头注明「依赖关系未接入」

### Requirement: 审批闸 SHALL 与编队策略一致

超过 `policy.approval_tier_ceiling` 的动作 SHALL 进入审批队列，卡片 MUST 显示「等你批准 · 风险 T3」；`escalation` 为 `ask_approval` 时 SHALL 进入审批，为 `notify` 时 SHALL 只发通知。批准 / 拒绝 MUST 走既有审批命令（`approval-hardening`），拒绝 MUST 允许附带反馈。审批卡 MUST 显式列出：要做什么、访问目标、权限、文件影响、命令、花费与批后预算、可恢复方式、过期时间；字段缺失时显示「未接入」而不是省略。

#### Scenario: 风险显式

- **WHEN** 一条 T3 动作进入审批
- **THEN** 审批卡 SHALL 显示访问目标域名、权限（如「网络只读」）、文件影响、约花费与批后预算、可恢复方式与过期时间，并提供「批准这一次 / 批准并对同类放行 24 小时 / 拒绝并说明 / 稍后提醒」

#### Scenario: 批准

- **WHEN** 用户在审批队列批准一条 T3 动作
- **THEN** 卡片 SHALL 回到「运行中」，且审批记录显示批准人与时间

#### Scenario: 降级——审批能力未开放

- **WHEN** 控制面未声明审批写入能力
- **THEN** 审批按钮 SHALL 置灰并说明「控制面未开放审批」，卡片仍显示等待状态

### Requirement: 卡片 SHALL 显示执行器徽章与所在 pane / 终端

每张 Run 卡、成员行、审批卡 MUST 显示执行器徽章（字标 + 品牌名，如「CX Codex」「CC Claude Code」「AC ACP」，未绑定时写「执行器未接入」）以及所在位置（`pane_ref · workspace_ref · terminal_id`），执行器不得只用颜色圆点表达。

#### Scenario: 在 herdr pane 中运行

- **WHEN** Run 绑定 herdr pane %3、工作区 ws_research
- **THEN** 卡片 SHALL 显示「CX Codex」徽章与「pane %3 · ws_research」

#### Scenario: 降级——无终端

- **WHEN** Run 没有 pane 或终端（控制面 Bot、排队中）
- **THEN** 位置 SHALL 显示「无终端 · 控制面」或「未分配 pane · 排队」，SHALL 不伪造 pane 号

### Requirement: 编队页 SHALL 带 needs-you inbox 与可折叠编队名册

编队页 SHALL 在侧栏提供「要你处理」inbox（审批 / 提问 / 对账，按优先级排序，带过期时间与「稍后提醒」）与编队名册（每个编队一行，显示满载 / 接近上限 / 超支徽章，空闲编队折叠成计数行）。

#### Scenario: 空闲编队折叠

- **WHEN** 有编队无活跃 Run
- **THEN** 名册 SHALL 把它们折叠为「空闲 N 个编队 · 已折叠」，展开后可见

#### Scenario: 稍后提醒

- **WHEN** 用户对一条提问选择「稍后提醒」
- **THEN** 该条 SHALL 移入「已稍后」分组并在到期后回到 inbox，计数 SHALL 只统计控制面返回的条目

### Requirement: 跨面交接 SHALL 保留原会话

成员详情 SHALL 提供「在 herdr 终端继续 / 在 Bots 会话继续 / 交给另一个成员」，并列出会带过去的上下文（目标与回合、随 Run 走的审批、产出）。交接后原会话 MUST 保留只读可切回，交接期间 MUST 不并发控制。

#### Scenario: 换到手机继续

- **WHEN** 用户选择「在 Bots 会话继续」
- **THEN** 控制面 SHALL 记录一条交接「本机 → Bots 会话 · 原会话保留」，待批审批 SHALL 不重复发起
