# 任务

## 合同与迁移

- [x] 固化 `assistant_runs`、queue、outbox、events、projection_versions 的 schema version、checksum 与 rollback 规则。
- [x] 将 `personal-assistant-control-plane-v1` 遗留的 PostgreSQL/Gateway 任务迁移到本 change，明确 owner、依赖和证据。（✅ 2026-11-19 证据：本 change `design.md` 新增 `## 8. 自 personal-assistant-control-plane-v1 的任务迁移`；Hermes 对接已按 `proposal.md`「已砍范围」移除，Gateway 仅保留仍有 owner 和证据缺口的 proxy identity / live SSE 事项。）
- [ ] 承接 `personal-assistant-intranet-mvp-v1` 的 PostgreSQL restart recovery、proxy identity 验收。已做部分：`server/tests/postgres-restart-recovery.integration.test.ts` 与专用 PostgreSQL 17 已通过 restart hydration。剩余验收：`bun test server/tests/postgres-restart-recovery.integration.test.ts server/tests/auth.test.ts && PA_AUTH_MODE=proxy bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g 'proxy|SSE|recovery'`；完成判据：本 change 的 verification 记录包含 restart recovery、可信反代 owner 注入、断线后 SSE cursor replay 三项 live 证据。Hermes 旧范围仍按 proposal 已砍范围处理。
- [x] 固化 ProductRun/Herdr/Gateway authority matrix 与事件反向同步边界。（✅ 2026-11-19 证据：本 change `design.md:40` 已有 `## 3. 权威矩阵` 完整表（能力 / 控制面 / Herdr·Gateway / 反向同步），覆盖 Run 状态、Goal、Approval、Receipt、终态/pane、Bot·Team Chat、stop·steer、Worktree·Checkpoint、Event·Projection version；specs/runtime-authority-event-recovery/spec.md 有对应 Requirement。）
- [x] 固化 HTTP/CLI/MCP async admission、receipt、poll、event cursor 合同；前端消费字段与错误/恢复语义已在客户端 handoff 冻结，live HTTP/SSE 联调仍待完成。

## Runtime repository

- [x] 将 async Run admission 接入 RuntimeRepository transaction。
- [x] 将 `drainQueuedRuns` 替换为 PostgreSQL 原子 claim/lease/fencing；不在数据库事务内调用外部 runtime。
- [x] 将 Outbox settle 与 Run、queue、event、projection version 放入 settle transaction；已完成 token fencing、projection CAS、late-CAS rollback 与 disposable PostgreSQL smoke。
- [x] 固化过期 lease 的 fencing 与 retry policy：safe retry 可重排，uncertain effect 不自动 reclaim 并进入 unknown/reconcile；已补 canonical Run/queue hydration、owner-scoped event sequence 与 outbox restart recovery。
- [x] 将 legacy `assistant_state` 降级为兼容 projection：durable runtime rows 在重启时覆盖 Run 状态并恢复 idempotency，禁止与 normalized runtime 并列成为 Run 真源。

## Interaction 与表面

- [x] Bot/Team InteractionLane 接线：FIFO、single-flight、queue-full、unknown 阻塞与 dispose。
- [x] Team/Subagent/Todo async admission 统一返回 queue_state、receipt_ref、poll/event links。
- [x] CLI/MCP 共享 AsyncAdmissionResponse，不把 accepted/queued 渲染成 running/completed。
- [x] 补齐服务端 `Last-Event-ID`、cursor replay-before-subscribe 顺序与 cursor expired HTTP 410 合同；完整 live BFF/SSE 端到端恢复仍待完成。

## 验收

- [x] disposable PostgreSQL migration 与 Run restart hydration evidence；已用本地专用 PostgreSQL 17 实测（容器 `lares-pg-test`，端口 `55440`，`db:migrate` 后运行 `postgres-cas.integration.test.ts` 与 `postgres-restart-recovery.integration.test.ts`），CAS 3/3、restart hydration/recovery 1/1 通过。
- [x] admission rollback、duplicate idempotency、SKIP LOCKED claim、lease fencing evidence。
- [ ] worker crash、Herdr socket disconnect/reconcile evidence。已做部分：`server/tests/herdr-core.test.ts:143-187` 覆盖本地 socket disconnect、process lost、unknown/reconcile。剩余验收：`bun test server/tests/herdr-core.test.ts && PA_LIVE=1 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g 'disconnect|reconcile|cursor'`；完成判据：live Herdr socket 断开不改 Run 成功态，页面显示对账，恢复后从最后 cursor 续传且不重复派发。
- [x] owner isolation、proxy identity、Worktree single-writer、Checkpoint hidden-ref evidence。（本地测试：`owner-isolation.test.ts`、`worktree-checkpoints.test.ts`、`brief-contract.test.ts`、`brief-state.test.ts`、`application-integration-e2e.test.ts`。）Social WorkOS 经 Vite 4248 访问 28878，以 `dev_owner` 身份通过 11/11。可信反代身份与 live SSE 恢复仍 `INTEGRATION_PENDING`。证据见 `temp/integration-test-runs/20261119-live-intranet-evidence/`。
- [x] InteractionLane Bot/Team burst、FIFO、unknown block、different lane concurrency evidence。`tests/interaction-lane-wiring.test.ts`: 12 pass / 0 fail, including concurrent queue-full no-partial-message evidence.
- [x] 运行 `openspec validate personal-assistant-async-orchestration-v2 --strict --no-interactive`。
- [x] 运行项目既有 typecheck/test/check/verify；真实 disposable PostgreSQL migration、db-check、settle、Run hydration 与 projection CAS rollback smoke 通过；本轮另以专用 `lares-pg-test`（55440）运行 PostgreSQL 集成腿，`postgres-cas` 3/3、`postgres-restart-recovery` 1/1、`postgres-async-run-wiring` 4/4 通过；**未运行 race**。
