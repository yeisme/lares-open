## ADDED Requirements

### Requirement: 服务端、节点与 Mock 的 `dev-host` 研发能力 SHALL 按扩展能力门控外置并保持兼容门面

`runtime/worktree.ts`、`team-playbooks.ts` 研发剧本、`node/internal/gitx/gitx.go`（`dev_host_git`）与 `AcpTeamShowcaseMock` SHALL 隔离在 `dev-host` 能力门控之后；关闭时 MUST 保留兼容类型与门面导出并返回结构化 `extension_disabled`（`501` / `CodeUnsupported`），且 `lares-node` 始终维持零监听端口。

#### Scenario: 关闭 `dev-host` 时通用控制面与 `gitx` 门控行为
- **WHEN** `dev_host_git` 与 `dev_host_worktree` 均为 `false`（默认通用模式）且调用方触发 worktree 创建或 `node` `git.diff` / `git.bundle` RPC
- **THEN** 控制面与 `lares-node` SHALL 分别返回结构化 `501 extension_disabled` 与 `CodeUnsupported`，`Hello.Capabilities` 不包含 `"worktree"`, `"git.bundle"`, `"git.diff"`，且通用非 Git Agent Team 运行测试全部通过

#### Scenario: 默认 Mock 场景零依赖 `AcpTeamShowcaseMock`
- **WHEN** 客户端或测试以默认 `'agent_team_ops'` 场景初始化 `@pa/api-mocks` 且未请求 `'acp_team_showcase'`
- **THEN** `packages/api-mocks/src/index.ts` SHALL NOT 加载 `acp-team-showcase-mock.ts`，仅在显式请求 `'acp_team_showcase'` 或调用 `loadDevHostMocks()` 时按需导入

### Requirement: Web `GitDiffPane` SHALL 按 `dev-host` 能力门控懒加载并在关闭时优雅降级

`apps/web/src/pages/fleet/GitDiffPane.tsx` 及其宿主挂载点（`WorkspaceDeck.tsx` 与 `FleetPaneWorkbench.tsx`）MUST 通过 `extension-gate.ts` 校验 `dev_host_git` 并采用 `React.lazy` 加载；关闭时 `/fleet` SHALL 隐藏或安全降级改动面板，不崩溃且不引入禁用重型编辑器壳。

#### Scenario: 关闭 `dev-host` 时访问 `/fleet` 工作区面板
- **WHEN** `capabilities.features.dev_host_git` 与 `capabilities.features.worktrees` 均为 `false` 且用户打开 `WorkspaceDeck` 或 `FleetPaneWorkbench`
- **THEN** `GitDiffPane` 分包 SHALL NOT 被加载，且切换至工作区其余标签页（如文件/终端/端口）正常渲染、零页面报错
