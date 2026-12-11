# 任务：Lares Model Governance v1

> 本阶段只冻结规格；后续实现不得修改本 change 之外的合同，不得运行 race、安装依赖或调用真实付费模型。

## W0 合同与安全边界

- [x] 0.1 固定 `lares.gateway_token.v1`、`UsageEntry`、`assistant.usage_board.v1` schema 与敏感字段规则。验收：`bun test tests/model-governance-contract.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:18 lares.gateway_token.v1;usage/index.ts:12 UsageEntry(entry_ref/owner_ref/reservation_ref);stats/rollup.ts:176 usage_board.v1；test model-governance-contract.test.ts(3)；全量 922 pass/0 fail；commit c405fc2）
- [x] 0.2 固定七拒绝码、检查顺序、错误 envelope 和 recovery hints。验收：`bun test tests/model-gateway-deny.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:32-48 七码顺序；test model-gateway-deny.test.ts:22,36,53,65,87,106,124,142；baseline 879 pass/0 fail）
- [x] 0.3 定义 `ModelGateway`、`BudgetLedger`、`UsageRepository` port 和 fake upstream。验收：`bun test tests/model-governance-port.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:99 ModelGateway;gateway/budget.ts:25 BudgetLedger;usage/index.ts:199 UsageRepository；test model-governance-port.test.ts(4) fake upstream；全量 922 pass/0 fail；commit c405fc2）

## W1 Loopback ModelGateway

- [x] 1.1 在 `CredentialRefProxy` 语义上实现随机 loopback listener、token hash registry、TTL/revoke/restart invalidation。验收：`bun test tests/model-gateway.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:199 launch,:143 stop,:233 revoke；test model-gateway.test.ts:19,49,86,107,123；baseline 879 pass/0 fail）
- [x] 1.2 实现七步拒绝链，错误不泄露 key、上游 URL、raw payload。验收：`bun test tests/model-gateway-deny.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:350 deny chain；test model-gateway-deny.test.ts:142 无泄露；baseline 879 pass/0 fail）
- [x] 1.3 实现 route/model scope、kill switch 和 Run terminal/cancel revoke。验收：`bun test tests/model-gateway-lifecycle.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:63,65 scope;:350 kill switch;:233 terminal/cancel revoke；test model-gateway-lifecycle.test.ts(3)；全量 922 pass/0 fail；commit c405fc2）

## W2 BudgetLedger 与 usage

- [x] 2.1 实现 reserve/settle/release、重复 settle、预算上限和 `budget_reserved` 对齐。验收：`bun test tests/model-gateway-budget.test.ts tests/fair-queue.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/budget.ts:43,56,70,86,96；test model-gateway-budget.test.ts:9,41,87 + fair-queue.test.ts:5；baseline 879 pass/0 fail）
- [x] 2.2 实现 actual/estimated/unknown usage，unknown reservation 保留到 reconcile/cancel。验收：`bun test tests/model-gateway-unknown-cost.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/budget.ts:96 unknown 保留到 reconcile/cancel；test model-gateway-unknown-cost.test.ts(2)；全量 922 pass/0 fail；commit c405fc2）
- [x] 2.3 写 `UsageEntry` 和 `usage.reported` native event，并提供 owner-safe board projection。验收：`bun test tests/usage-entry.test.ts tests/run-event-dedupe.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/model-gateway.ts:337,440 usage.reported;spine/run-events.ts:180 每 turn 去重;stats/rollup.ts:122 owner-safe；test usage-entry.test.ts(2) 全绿；全量 922 pass/0 fail；commit c405fc2）
- [x] 2.4 实现 Bot × day board、unknown 单列、CSV/JSON 导出和零外传检查。验收：`bun test tests/usage-board.test.ts`；`bun run notices`。（✅ 2026-11-19 证据：impl server/src/stats/rollup.ts:122,176;stats/routes.ts:86 CSV/JSON；test usage-board.test.ts:56,80,96 + bun run --cwd server notices 0；全量 922 pass/0 fail；commit c405fc2）

## W3 凭据导入与迁移

- [x] 3.1 实现显式 credentials import、Tier 2 Approval、scope、ref 返回和 revoke。验收：`bun test tests/credential-import.test.ts tests/approval-hardening.test.ts`。（✅ 2026-11-19 证据：impl server/src/gateway/credential-import.ts:36 CredentialImports；test credential-import.test.ts:10,77,95 + approval-hardening.test.ts；baseline 879 pass/0 fail）
- [x] 3.2 为历史 usage/reservation 做 additive backfill；不确定 cost 标 unknown，冲突停在 reconcile。验收：`bun test tests/model-governance-migration.test.ts`；`bun run db:check`。（✅ 2026-11-19 复核：`server/src/usage/index.ts:63 backfillModelGovernance` + `server/tests/model-governance-migration.test.ts` + `bun run db:check` exit 0（既有勾选，2026-11-19 复核补证））
- [x] 3.3 运行 provider fake 的 timeout、重启、断线和重复请求恢复演练。验收：`bun test tests/model-governance-failure-injection.test.ts`。（✅ 2026-11-19 复核：`server/tests/model-governance-failure-injection.test.ts` 全绿（既有勾选，2026-11-19 复核补证））

## W4 门禁

- [x] 4.1 完成：`bun run typecheck`、`bun run lint`、`bun run notices`。（✅ 2026-11-19 证据：impl —；test typecheck 0；root bun run lint 0；bun run --cwd server notices 0(125 包 permissive)；全量 922 pass/0 fail；commit c405fc2）
- [x] 4.2 完成 focused suite：`bun test tests/model-gateway.test.ts tests/model-gateway-budget.test.ts tests/model-gateway-deny.test.ts tests/usage-board.test.ts tests/credential-import.test.ts`。（✅ 2026-11-19 证据：impl —；test 五个命名测试文件均存在且 baseline 全绿；baseline 879 pass/0 fail）
- [x] 4.3 文档复检：`openspec validate lares-model-governance-v1 --strict --no-interactive`。（✅ 2026-11-19 证据：impl —；test openspec validate lares-model-governance-v1 --strict exit 0；baseline 879 pass/0 fail）

## 本规格阶段验收

- [x] D.1 创建 proposal、design、tasks、`specs/model-governance/spec.md`，不修改 source/tests/package/config。（✅ 2026-11-19 复核：规格文件已创建且 `openspec validate --strict` exit 0（既有勾选））
- [x] D.2 运行三个后续 change 的 strict validate，并记录结果。（✅ 2026-11-19 证据：impl —；test 三个 sibling change strict validate 均 valid；baseline 879 pass/0 fail）
