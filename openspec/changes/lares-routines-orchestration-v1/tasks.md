# 任务：Lares Routines Orchestration v1

每期独立可验证、各自在能力位后上线；不使用 `-race`。

## P0 规格与契约

- [x] P0 `T-lares-routines-spec`：冻结 OpenSpec 变更与 `packages/contracts/src/routines.ts`。验收：`openspec validate lares-routines-orchestration-v1 --strict --no-interactive`；`bun test packages/contracts/tests/routines.test.ts`；`bun run typecheck`。

## P1 核心

- [x] P1 `T-lares-routines-core`：cron 求值器、建表（`assistant.routines.v1`）、存储、服务、tick、cron/once 触发、Bot 目标、立即运行、历史、resident 投影。开工先核实 `Run.spawned_by` 是否需扩展联合类型。验收：`bun test server/tests/routines-cron.test.ts server/tests/routines.test.ts server/tests/bots-teams-split.test.ts`。

## P2 Web 例行

- [x] P2 `T-lares-routines-web`：`routines` 场景与导航、`pages/routines/*`、Bot 日程编辑器、`packages/api-client/src/routines-api.ts`。验收：`bun run --cwd apps/web test:unit tests/unit/routines.test.tsx`；`bun run --cwd apps/web test:e2e tests/e2e/routines.spec.ts`。

## P3 分阶段剧本

- [x] P3 `T-lares-staged-playbook`：`orchestrator.ts`、`ControlPlane.startStageRun`、Team 目标、`StagedRunProgress`。开工先核实是否有同 `order` 的并行阶段。验收：`bun test server/tests/staged-playbook.test.ts`；`bun run --cwd apps/web test:e2e tests/e2e/team-staged.spec.ts`。

## P4 触发器

- [x] P4 `T-lares-routines-triggers`：`POST /v1/routines/:ref/fire` 与事件触发。验收：`bun test server/tests/routines-fire.test.ts`（401、loopback、重放、自激防护）。

## P5 统一收件箱

- [x] P5 `T-lares-inbox-unified`：新条目类型、`assistant_inbox_read`、`InboxTab.tsx`。开工先核实 `resident-inbox.test.ts` 是否对 `by_kind` 精确相等。验收：`bun test server/tests/resident-inbox.test.ts`；`bun run --cwd apps/web test:unit tests/unit/inbox-tab.test.tsx`。

## P6 运行预算

- [x] P6 `T-lares-run-budgets`：`budgets.ts`、预算表、`BudgetPanel.tsx`。验收：`bun test server/tests/run-budgets.test.ts`。

## P7 Bot / Team 创建

- [x] P7 `T-lares-bot-team-setup`：Bot 模板、`from-playbook`、`NewBotDialog` / `TeamForm`。验收：`bun test server/tests/agent-teams.test.ts`。

## 上线前 P1 修复（Codex 验收）

- [x] P1-1 阶段 `worktree_mode` 透传：`orchestrator.ts` `stageIsolation` → `startStageRun` → `spawnChildRun`；验收：`bun test server/tests/staged-playbook.test.ts`（stage worktree isolation）。
- [x] P1-2 创建幂等：`RoutineService.createIdempotent`（scope `routines:create`），Web 端 `useCreateKey`；验收：`bun test server/tests/routines.test.ts`（routine create idempotency）。
- [x] P1-3 `/fire` 请求级限流：`routines/fire-limit.ts`（source / auth_fail / routine 三档，键空间有上限）；验收：`bun test server/tests/routines-fire.test.ts`（fire request-level rate limit）。
- [x] P1-4 Webhook / 事件 / 令牌轮换 UI：`TriggerExtras.tsx`、`trigger-model.ts`、`rotateToken` 传输；验收：`bun run --cwd apps/web test:unit tests/unit/routines.test.tsx`；`bun run --cwd apps/web test:e2e tests/e2e/routines.spec.ts`。
