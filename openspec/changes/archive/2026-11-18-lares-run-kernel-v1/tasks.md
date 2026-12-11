# 任务：Lares Run Kernel v1

> 当前阶段只冻结规格。以下任务是后续实现清单，未开始；不得修改 `src/tests/package/config`，不得运行 race，不调用真实付费模型。

## W0 合同与 port

- [x] 0.1 固定 `RunLifecycle` 状态、转换表、revision/fencing 和错误恢复 registry。验收：`bun test tests/run-kernel-contract.test.ts`；无效转换、终态和 owner scope 均有 fixture。（✅ 2026-11-19 证据：impl server/src/run-kernel/lifecycle.ts:4-20 (types.ts:4 状态表)；test run-kernel-contract.test.ts:17,38,52,84；baseline 879 pass/0 fail）
- [x] 0.2 定义 `RunRepository`、`RunEventRepository`、`ReceiptRepository`、`RunOutboxRepository`、`GoalEvidencePort` 的类型与 fake contract。验收：`bun test tests/run-repository-port.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/ports.ts:7,15,21,26,32；test run-repository-port.test.ts:16,30,41,117；baseline 879 pass/0 fail）
- [x] 0.3 固定 `assistant.run_event.v1` 的字段、dedupe、source priority、cursor 和 metadata redaction。验收：`bun test tests/run-event-spine.test.ts tests/run-event-dedupe.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/event-contract.ts:6,7,10,13,27；test run-event-spine.test.ts:16 + run-event-dedupe.test.ts:7,19,26,46,73；baseline 879 pass/0 fail）

## W1 生命周期与 EventSpine

- [x] 1.1 实现 admission → queued → running 的事务和 worker fencing；外部 I/O 在事务外。验收：`bun test tests/run-kernel.test.ts tests/outbox-fencing.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/db-adapter.ts withTransaction(Drizzle tx)+:19 CAS+:30 outbox；test run-kernel.test.ts(4)+outbox-fencing.test.ts(3)；commit a3cd083）
- [x] 1.2 实现 `native > hook > transcript` 合并、每 turn 单 usage 事件和 Herdr `observability.gap`。验收：`bun test tests/run-event-spine.test.ts tests/herdr-core.test.ts`。（✅ 2026-11-19 证据：impl server/src/spine/run-events.ts:364 mergeLayer,:180 单 usage,:294 gap；test run-event-spine.test.ts:63,98 + herdr-core.test.ts；baseline 879 pass/0 fail）
- [x] 1.3 实现事件 cursor、子 Run 投影、正文 blob 引用和 owner-safe 查询。验收：`bun test tests/run-events-projection.test.ts tests/owner-isolation.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/db-adapter.ts:27 cursor+spine/run-events.ts:422 子Run投影,:345 blob；test run-events-projection.test.ts(3)+owner-isolation.test.ts(2)；commit a3cd083）

## W2 ReceiptGate、Reconcile 与 Goal 边界

- [x] 2.1 实现控制面重跑验收命令并签发 `ExecutionReceipt`；执行器自报完成不得绕过 gate。验收：`bun test tests/receipt-gate.test.ts`。（✅ 2026-11-19 复核：`server/src/run-kernel/receipt-gate.ts:51,56` + `server/tests/receipt-gate.test.ts` 全绿（既有勾选，2026-11-19 复核补证））
- [x] 2.2 实现 `unknown`、`reconcile_required`、三类 ReconcileEvidence 和原 command 绑定。验收：`bun test tests/reconcile.test.ts`。（✅ 2026-11-19 复核：`server/src/run-kernel/receipt-gate.ts:80-93` + `main.ts` 接线 `HerdrReconcilePort` + `server/tests/reconcile.test.ts`（既有勾选；2026-11-19 由 commit a3cd083 补齐生产 ReconcilePort 后真正成立，此前生产恒为 insufficient））
- [x] 2.3 验证 unknown 不重放、Herdr gap 不改状态、Goal 不自动完成。验收：`bun test server/tests/receipt-gate.test.ts server/tests/reconcile.test.ts`。证据：ReceiptGate 测试覆盖 Goal evidence 不写入和 unknown 只进 reconcile。（✅ 2026-11-19 复核：命名测试 run-unknown-recovery.test.ts(3) + goal-completion-boundary.test.ts(1) 已补齐并全绿，先前勾选自此可举证；commit a3cd083）

## W3 migration 与恢复

- [x] 3.1 加入旧 repository adapter、双读 shadow diff、additive migration 和 checksum。验收：`bun test tests/run-migration.test.ts`；`bun run db:check`。（✅ 2026-11-19 证据：impl server/src/run-kernel/db-adapter.ts:37 shadowDiffRuns + server/src/db/migrate.ts:337-345 checksum；test run-migration.test.ts:6; bun run db:check exit 0；baseline 879 pass/0 fail）
- [x] 3.2 注入事务失败、断线、进程丢失、重复 settle、迁移冲突。验收：`bun test tests/run-failure-injection.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/db-adapter.ts:19 CAS + outbox :30；test run-failure-injection.test.ts:5；baseline 879 pass/0 fail）
- [x] 3.3 演练关闭 dispatch flag 的 rollback，确认 canonical revision、unknown 和 outbox 不被删除/重放。验收：`bun test tests/run-rollback.test.ts`。（✅ 2026-11-19 证据：impl server/src/run-kernel/db-adapter.ts:37 + 内核 unknown 语义；test run-rollback.test.ts:6；baseline 879 pass/0 fail）

## W4 证据与门禁

- [x] 4.1 写 contract、integration、security evidence 到 `temp/integration-test-runs/<run-id>/`，不含 secrets。验收：`bun test tests/run-kernel.test.ts tests/reconcile.test.ts`。（✅ 2026-11-19 证据：impl —；test 证据包 temp/integration-test-runs/20261118T162936Z-run-kernel 六件套（gitignore 未入库）；commit a3cd083）
- [x] 4.2 完成实现门禁：`bun run typecheck`、`bun run lint`、`bun test tests/run-kernel.test.ts tests/run-event-spine.test.ts tests/reconcile.test.ts`。（✅ 2026-11-19 证据：impl —；test typecheck 0；root lint 0；focused 12 文件 41 pass/0 fail；全量 895 pass/5 skip/0 fail；commit a3cd083）
- [x] 4.3 文档复检：`openspec validate lares-run-kernel-v1 --strict --no-interactive`。（✅ 2026-11-19 证据：impl —；test openspec validate lares-run-kernel-v1 --strict exit 0；baseline 879 pass/0 fail）

## 本规格阶段验收

- [x] D.1 创建 `.openspec.yaml`、proposal、design、tasks 与 `specs/run-kernel/spec.md`，不修改 source/tests/package/config。（✅ 2026-11-19 复核：规格文件已创建且 `openspec validate --strict` exit 0（既有勾选））
- [x] D.2 运行三个后续 change 的 strict validate，并记录结果。（✅ 2026-11-19 证据：impl —；test 三个 sibling change strict validate 均 valid；baseline 879 pass/0 fail）
