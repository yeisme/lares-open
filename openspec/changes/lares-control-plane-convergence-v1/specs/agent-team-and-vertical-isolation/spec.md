## ADDED Requirements

### Requirement: AgentTeam and GroupThread SHALL converge teams and social collaboration with compatibility facades
控制面 SHALL 将 `server/src/teams/` 与 `server/src/social/` 的核心协同模型收敛为统一的 `AgentTeam` + `GroupThread`（保留 `/standup`、`/handoff`、`/debate` 与 `OrgSpace` 协同原语），并在 `server/src/teams/` 与 `server/src/social/` 保留向后兼容重导出门面，确保 `cli.ts`、`mcp.ts`、`http/server.ts`、`routines/`、`bots/continuity.ts`、`contracts/lares-bot.ts`、`queue/admission-boundary.ts`、`demo*.ts`、`panes/index.ts`、`scenarios/index.ts`、`core.ts` 与 `main.ts` 等 14 个次级调用方保持 100% 类型安全。

#### Scenario: Secondary team and social callers compile and run without breaking changes
- **WHEN** `cli.ts`、`mcp.ts`、`http/server.ts`、`bots/continuity.ts` 或 `queue/admission-boundary.ts` 等 14 个调用方消费 `teams/` 或 `social/` 导出符号
- **THEN** 兼容重导出门面 SHALL 路由至统一的 `AgentTeam` + `GroupThread` 实现并保持既有测试通过

### Requirement: Team playbooks SHALL remove mandatory engineering templates, worktrees, and four-seat lock
`server/src/team-playbooks.ts` SHALL 将 `TeamPlaybookStage` 中的 `herdr_template` 与 `worktree_mode` 从必填字段改为可选字段，非研发编队剧本 SHALL NOT 被强制绑定终端模板或 Git Worktree；`server/src/teams/from-playbook.ts:15-25` SHALL 解除 `Seat = 'lead' | 'researcher' | 'implementer' | 'reviewer'` 的 4 研发席位硬编码锁，支持通用角色（研究、运营、客服、审批、分析等）与动态能力标签映射。

#### Scenario: General-purpose playbook instantiates an AgentTeam without Herdr or Git worktree
- **WHEN** 调用 `from-playbook` 基于不含 `herdr_template` 与 `worktree_mode` 的通用运营/研究剧本创建 `AgentTeam`
- **THEN** 控制面 SHALL 成功创建对应角色与能力标签的 `AgentTeam`
- **AND** SHALL NOT 报错或自动申请 `isolated_worktree` 租约

### Requirement: Vertical domain modules SHALL be isolated behind default-off feature flags
控制面 SHALL 为 `server/src/commerce/`、`server/src/media/` 与 `server/src/scenarios/` 在 `server/src/http/server.ts:1485-1492`、`server/src/cli.ts`、`server/src/mcp.ts` 与 `server/src/main.ts` 引入默认关闭的特性开关（`LARES_ENABLE_VERTICAL_MODULES=0`）。默认配置下，通用控制面 MUST NOT 暴露垂直行业 HTTP 路由、CLI 子命令或 MCP 工具/资源；仅当显式启用开关时才加载对应挂载点。

#### Scenario: Default runtime disables commerce, media, and scenarios endpoints
- **WHEN** 控制面在未设置 `LARES_ENABLE_VERTICAL_MODULES=1` 的默认状态下启动
- **THEN** `http/server.ts`、`cli.ts` 与 `mcp.ts` SHALL NOT 注册 `commerce`、`media` 或 `scenarios` 路由、命令及 MCP 工具
- **AND** 请求对应垂直 HTTP 路径 SHALL 返回 404 或功能未启用响应，而通用控制面功能不受影响

### Requirement: Web Bots and Teams management surfaces SHALL merge and eliminate BotManagement duplication
前端 SHALL 将 `apps/web/src/pages/bots/BotsManagePage.tsx` 与 `apps/web/src/pages/bots/TeamsManagePage.tsx` 收敛为统一的 Bots & Teams 管理页面，移除重复的 `apps/web/src/pages/bots/BotManagement.tsx`（及 `BotsPage.tsx:1577` 旧嵌入引用），同步更新 `apps/web/src/App.tsx` 路由（`/bots/manage` 与 `/teams/manage` 指向统一管理页或保留兼容导航）及 `apps/web/tests/unit/agent-assisted-dialogs.test.tsx`。

#### Scenario: Unified Bots and Teams management passes agent-assisted-dialogs tests
- **WHEN** 用户访问统一后的 Bots & Teams 管理入口并运行 `agent-assisted-dialogs.test.tsx`
- **THEN** Bot 与 Team 管理交互 SHALL 在单一页面树内完成，`BotManagement.tsx` SHALL 不再存在且全部关联单测通过
