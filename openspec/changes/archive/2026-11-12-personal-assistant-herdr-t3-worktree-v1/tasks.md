# Tasks

- [x] 1.1 [CONTRACT] 建立 `personal-assistant-herdr-t3-worktree-v1` OpenSpec 提案、设计、规格与根级 handoff 说明。
- [x] 1.2 [BACKEND] 实现 `src/runtime/herdr-core.ts`（`HerdrCoreClient`、`FakeHerdrCoreClient`、`HerdrCoreRuntime`、模板目录、OSC 7501 状态流、Socket 故障隔离与 `missed` 恢复）及 `scripts/herdr-templates/*.md`。
- [x] 1.3 [BACKEND] 实现 `src/runtime/outbox.ts`（`CommandReceipt` 幂等落盘、`OutboxEffect` 队列与 `DrainableEffectWorker`）。
- [x] 1.4 [BACKEND] 实现 `src/runtime/worktree.ts`（`WorktreeManager` 单写入者租约、`~/.herdr/worktrees/<repo>/<branch>` 映射、Hidden Git Ref Checkpoint 创建/恢复与三步安全清理判定）。
- [x] 1.5 [BACKEND] 实现 `src/triage.ts`（T3/Herdr-T3 式 `needs_you` / `Settle` / `Snooze` 状态机、双向 `hc label` 同步、Scheduler 到期唤醒）与 Subagent 审批冒泡 / 带反馈拒绝转向。
- [x] 1.6 [BACKEND] 扩展 `src/core.ts`、`src/db/schema.ts`、`src/db/migrate.ts`、`src/persistence.ts` 与 `Taskfile.yml`，接入全部新路由、快照投影与 Drizzle 持久化表。
- [x] 1.7 [BACKEND] 编写 `tests/herdr-core.test.ts`、`tests/worktree-checkpoints.test.ts`、`tests/triage-outbox.test.ts` 并运行 `bun run verify` 生成脱敏六件套证据。
