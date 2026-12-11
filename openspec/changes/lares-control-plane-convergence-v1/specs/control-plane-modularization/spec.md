## ADDED Requirements

### Requirement: ControlPlane SHALL split server/src/core.ts into four isolated domain modules with a backward-compatible facade
控制面 SHALL 将 7,837 行的 `server/src/core.ts` 领域逻辑按清晰边界拆分为 4 个独立服务端模块目录：`server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]` 与 `server/src/approvals/ [NEW]`。`server/src/core.ts` MUST 退化为组合上述 4 个领域模块并保留全部既有公共类型与 `ControlPlane` 方法签名的薄兼容门面，确保所有现有服务端调用方（`main.ts`、`http/server.ts`、`cli.ts`、`mcp.ts`、`tests/`）零破坏性回归。

#### Scenario: Goals domain module enforces CompletionEvidence boundary independently
- **WHEN** 调用 `ControlPlane.createGoal`、`updateGoal`、`addObservation` 或 `completeGoal`
- **THEN** `core.ts` 门面 SHALL 将调用委托给 `server/src/goals/ [NEW]` 实现
- **AND** `completeGoal` MUST 校验显式 `CompletionEvidence`，不因关联 Run 成功而自动完结 Goal

#### Scenario: Runs, Subagents, and Approvals modules operate without circular imports
- **WHEN** 拆分后的 `server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]` 与 `server/src/approvals/ [NEW]` 通过显式端口与依赖注入协同工作
- **THEN** 四大域之间 SHALL 不存在直接的环形模块实现引用，`bun run typecheck` 与 `bun run test:server` SHALL 全部通过

#### Scenario: Secondary callers continue importing from core.ts transparently
- **WHEN** 既有服务端文件从 `server/src/core.ts` 导入 `ControlPlane`、`Store` 或既有领域类型
- **THEN** 所有导出的公共类型与方法签名 SHALL 保持向后兼容
