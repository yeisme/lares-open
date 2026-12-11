# Tasks

- [x] M1 冻结 Agent Plan 常量、Zod/TypeScript schema、ETag 校验和 CLI 适配信息。
- [x] M1 扩展 BFF HTTP 与 plan_v1 Mock CRUD、决策、批准、修订、取消。
- [x] M2 冻结工作二级菜单能力位与 SafeUiPreferences 增量字段。
- [x] M3 实现递归 Pane 树纯函数、自动剪枝、浮窗和旧布局迁移。
- [x] M3 提供四套内置预设与自定义预设序列化校验。
- [x] BACKEND 阶段接入控制面持久化和真实执行器。
- [x] FRONTEND 阶段接入工作菜单、工坊计划镜头和拖拽交互。

## CONTRACT verification

- openspec validate lares-plan-workshop-panes-v1 --strict
- bun test packages/contracts/tests packages/client-core/tests packages/api-client/tests packages/api-mocks/tests
- bun run typecheck
