## ADDED Requirements

### Requirement: Bot 模板 SHALL 提供只读预设

`GET /v1/bot-templates` SHALL 返回 `{ items, total }` 的 `BotTemplate`；选择模板仅预填创建表单，SHALL NOT 自动创建 Bot 或自动启用 resident。

#### Scenario: 选择模板

- **WHEN** 用户在 NewBotDialog 选择模板
- **THEN** 表单 SHALL 预填 `job / role_summary / prompt`，用户确认前不产生写入

### Requirement: 从剧本创建团队

`POST /v1/agent-teams/from-playbook` SHALL 按剧本角色补默认 `capabilities`，由阶段顺序推导 `dependencies`；`lead_bot_ref` 与 `member_bot_refs` 缺省时 SHALL 返回可读的缺失角色错误而非静默造 Bot。

#### Scenario: 推导依赖

- **WHEN** 剧本阶段为 plan(1) → implement(2) → review(3)
- **THEN** 创建的团队 SHALL 带 implement 依赖 plan、review 依赖 implement

#### Scenario: 角色无 Bot

- **WHEN** 某必需角色没有对应 Bot
- **THEN** SHALL 返回 4xx 并列出缺失角色，SHALL NOT 创建半成品团队

### Requirement: 既有投影形状不变

`/v1/bots` 与 `/v1/agent-teams` 的投影形状 SHALL 保持不变（受 `bots-teams-split.test.ts` 快照约束）。

#### Scenario: 快照

- **WHEN** 运行 `bots-teams-split.test.ts`
- **THEN** SHALL 通过且无快照变更
