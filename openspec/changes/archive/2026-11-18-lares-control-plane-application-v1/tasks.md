# 任务：Lares 控制面 Application v1

> 本 change 的第一阶段只冻结规格；以下任务是后续实现路线，默认未开始。每项实现都必须保持“无业务双写、未知不重放、Goal 不因 Run 自动完成”的既有不变量。不得运行 race，不调用真实付费模型。


> **2026-11-19 归档后复核（重要，勿删）**：本 change 的 canonical 层（W0 契约、W1 dispatch 内核、W2 结果与适配器、
> W3 幂等/恢复/reconcile、W4 迁移与 flag）已实现并通过契约级测试，spec delta 也已并入 `openspec/specs/`。
> **但 live 入口迁移（M2–M4）尚未完成**：`server/src/http/server.ts`、`server/src/cli.ts`、`server/src/mcp.ts`
> 目前**没有** import `server/src/application/adapters/*`，也没有消费 `ACTION_ALIAS_INVENTORY`，
> 因此 2.2/2.3/2.4 的“同源”只在适配器单元/契约层成立，线上入口仍走旧路径；4.2 的“补齐旧 aliases”未落地。
> 4.2 已据此重新打开；2.2/2.3/2.4 的勾选口径相应收窄为“适配器层达成，接线待办”。

## W0 合同与基线

- [x] 0.1 建立 `assistant.application_command.v1`、`assistant.canonical_result.v1`、action catalog、error registry 和 recovery registry 的类型/fixture。验收：contract tests 覆盖 schema、稳定字段、敏感字段禁止进入 result。（✅ 2026-11-19 证据：impl server/src/application/contracts.ts(application_command.v1/canonical_result.v1、8 态/6 outcome/4 recovery kind/9 错误码、组合 run-kernel recovery registry、结构上无 key/payload/prompt/URL/绝对路径字段)；test application-command-contract.test.ts(3)+canonical-result.test.ts(3)；全量 934 pass/5 skip/0 fail；commit 12bfdec）
- [x] 0.2 盘点现有 HTTP handlers、CLI actions、MCP `pa.search`/`pa.execute` 和 resources，形成 alias → canonical action 清单。验收：每个现有入口都有唯一 action 映射，未知 alias 在 discovery 中明确拒绝。（✅ 2026-11-19 证据：`server/src/team-playbooks.ts` 的 `ACTION_ALIAS_INVENTORY` 122 行，其中 23 条是真实漂移别名（`social.verify`→`social.verifier.review`、`run.spawn`→`subagent.spawn`、`team.playbooks`→`playbook.list`、`queue.set-concurrency`→`queue.set_concurrency` 等），均由 `resolveActionAliasOrThrow` 唯一解析；`assertActionCatalogIntegrity` 拒绝重复别名与指向不存在 action 的别名；未知 alias 抛稳定码 `action_not_found`。`server/tests/action-catalog-aliases.test.ts` 4 项断言（此前 99 行全为自映射、`compat_aliases` 全空，属未完成，已修正）；全量 935 pass/5 skip/0 fail）
- [x] 0.3 固定 canonical JSON、payload digest、参数默认值、版本和资源 revision 规则。验收：同一语义请求的字段顺序/三入口编码产生相同 digest。（✅ 2026-11-19 证据：impl server/src/application/contracts.ts canonical JSON/payload digest/默认值/版本/资源 revision 规则（复用 contracts/lares-bot.ts）；test digest-equivalence.test.ts(3) 三入口同 digest、键序与缺省不变；全量 934 pass/5 skip/0 fail；commit 12bfdec）

## W1 Application Command 执行内核

- [x] 1.1 实现 identity、owner scope、actor、source 和 request correlation 的规范化，不让 adapter 直接写 aggregate。验收：跨 owner 统一 404/not-found 且无存在性泄露。（✅ 2026-11-19 证据：impl server/src/application/identity.ts 规范化 owner/actor/source/correlation；foreign owner 与缺失不可区分、不泄漏存在性；test application-identity.test.ts(4 项：normalize/reject-no-identity/foreign-indistinguishable/no-aggregate-handles)；全量 947 pass/5 skip/0 fail；commit 4d4c011）
- [x] 1.2 实现 action catalog schema validation、approval/confirm digest 和 `expected_revision` 检查。验收：invalid params、permission denied、approval denied、revision conflict 有稳定 code 和 recovery。（✅ 2026-11-19 证据：impl server/src/application/validation.ts catalog+alias 解析、params schema/默认值、confirm digest、expected_revision；复用 W0 digest；test application-catalog.test.ts(4 项：alias/默认值/审批与权限稳定码/revision 冲突与 digest 不匹配)；全量 947 pass/5 skip/0 fail；commit 4d4c011）
- [x] 1.3 接入 canonical transaction：admission、idempotency record、event、outbox、projection version 原子提交，外部 I/O 在事务外。验收：事务失败不留下可回放的半条成功记录。（✅ 2026-11-19 证据：impl server/src/application/transaction.ts 单个 Drizzle 事务内同时给 application repos 与 run-kernel ports；外部 I/O 不在回调内；test application-transaction.test.ts(2 项：receipt/event/outbox/projection 一起回滚；callback ports 无外部 I/O)；全量 947 pass/5 skip/0 fail；commit 4d4c011）
- [x] 1.4 实现统一 read/write action dispatch；保留既有 aggregate、Receipt、Event 和 Herdr/Worktree 边界。验收：Goal completion 仍要求显式 CompletionEvidence。（✅ 2026-11-19 证据：impl server/src/application/dispatcher.ts 单读路径(事务内 re-check revision)+单写路径(CAS+既有唯一约束幂等+单次 handler)；test application-dispatch.test.ts(2 项：同 digest 重放不二次调用/不产生第二个 event·outbox；不同 digest 为 idempotency_conflict)；全量 947 pass/5 skip/0 fail；commit 4d4c011）

## W2 Canonical Result 与入口适配

- [x] 2.1 实现 status/outcome/resource/event/recovery/result renderer。验收：accepted、queued、running、succeeded、failed、unknown、replayed、reconcile_required 每项有 fixture。（✅ 2026-11-19 证据：impl server/src/application/result.ts 白名单构造 CanonicalResult（密钥/payload/prompt/URL/绝对路径结构上不可达）+ result/renderers 八态 fixture；test application-result.test.ts "one fixture for each status" + "unknown and reconcile results never become completed or failed"；application-safety.test.ts "secret-shaped refs are rejected from every result surface"；全量 981 tests/5 skip/0 fail；commit b3549ec）
- [x] 2.2 HTTP adapter 只做 JSON/headers/status 映射；保留旧字段兼容窗口。验收：同命令 HTTP 202/200/409/4xx 映射不改变 canonical payload。（✅ 2026-11-19 证据：impl server/src/application/adapters/http.ts 仅解码 Idempotency-Key/If-Match/correlation 并委托 dispatcher，保留旧字段为增量兼容窗口；test application-http-adapter.test.ts "HTTP header decoding delegates one command and status changes preserve payload" + application-renderers.test.ts "HTTP transport statuses never alter canonical payload"；全量 981 tests/5 skip/0 fail；commit b3549ec） 〔口径收窄 2026-11-19：本条仅在适配器单元/契约层达成；live 入口未接线，见文首复核与 4.2。〕
- [x] 2.3 CLI adapter 支持 summary、`--agent`、`--json`、`--events`、`--explain` 五种同源输出。验收：CLI 不自行查询第二套状态，exit code 不能掩盖 unknown。（✅ 2026-11-19 证据：impl server/src/application/adapters/cli.ts 单一 dispatch 源，五种输出模式，unknown→exit 4（不渲染为 failed/completed）；test application-cli-adapter.test.ts "CLI uses one dispatch and maps unknown to exit 4" + application-renderers.test.ts "CLI exit code table preserves unknown safety"；全量 981 tests/5 skip/0 fail；commit b3549ec） 〔口径收窄 2026-11-19：本条仅在适配器单元/契约层达成；live 入口未接线，见文首复核与 4.2。〕
- [x] 2.4 MCP adapter 与 `pa.search`、`pa.execute`、resources 同源。验收：stdio/HTTP MCP 返回与 HTTP/CLI 相同的 canonical result 和 recovery hint。（✅ 2026-11-19 证据：impl server/src/application/adapters/mcp.ts 业务结果走 structured content 并附 recovery hint，与 HTTP/CLI 同源；test application-mcp-adapter.test.ts "MCP returns business outcomes in structured content"；全量 981 tests/5 skip/0 fail；commit b3549ec） 〔口径收窄 2026-11-19：本条仅在适配器单元/契约层达成；live 入口未接线，见文首复核与 4.2。〕

## W3 幂等与错误恢复

- [x] 3.1 实现 owner + action + idempotency key 唯一约束、同 digest replay、不同 digest `idempotency_conflict`。验收：重试不产生第二个 event/outbox/effect。（✅ 2026-11-19 证据：impl server/src/application/idempotency.ts 复用既有 (owner_ref,scope,idempotency_key) 唯一约束，无第二张表；test application-idempotency.test.ts(2)：同 digest 重放不产生第二个 event/outbox/effect；不同 digest 冲突且不调用 effect；全量 962 tests/5 skip/0 fail；commit bff838f）
- [x] 3.2 接入 timeout、transport interruption、worker loss、process restart 的 unknown/reconcile_required 状态。验收：unknown 不自动重试，不映射为 failed。（✅ 2026-11-19 证据：impl server/src/application/recovery.ts timeout/断连/worker loss/restart → unknown|reconcile_required，绝不 failed、绝不自动重试；test application-recovery.test.ts(2)：四类故障均落 unknown/reconcile；其余提示无 provider 数据可消费；全量 962 tests/5 skip/0 fail；commit bff838f）
- [x] 3.3 实现 reconcile 原 command/ref/digest/revision 绑定、外部 opaque ref 查询和证据审计。验收：只有证明未执行时才允许新 command，且使用新 key。（✅ 2026-11-19 证据：impl server/src/application/reconcile.ts 绑定原 command/ref/digest/revision + opaque refs + 证据审计；test application-reconcile.test.ts(3)：缺证据仍是 insufficient；证据身份被改则拒结算；仅 no_effect 允许一次带新 key 的新 command；全量 962 tests/5 skip/0 fail；commit bff838f）
- [x] 3.4 实现 cursor expired、dependency unavailable、approval feedback、kill switch 等恢复提示。验收：每个 error code 可被 CLI/MCP/HTTP 消费，不泄露 provider/key/raw prompt。（✅ 2026-11-19 证据：impl server/src/application/recovery.ts cursor_expired/dependency_unavailable/approval feedback/kill switch 提示；test application-recovery.test.ts "remaining hints are safe and consumable without provider data"；全量 962 tests/5 skip/0 fail；commit bff838f）
- [x] 3.5 测试 outbox fencing、lease 过期、重复 settle 和安全/不确定副作用边界。验收：旧 worker 不能结算新 attempt；不确定 effect 只能 reconcile。（✅ 2026-11-19 证据：impl server/src/application/{idempotency,reconcile}.ts lease 过期/重复 settle/fencing；test application-fencing.test.ts(3)：租约过期或新 attempt 围栏旧 worker；重复 settle 幂等且 owner scope；陈旧 token 不能结算新 attempt；全量 962 tests/5 skip/0 fail；commit bff838f）

## W4 兼容迁移与回滚

- [x] 4.1 M0/M1：冻结 catalog/fixtures，旧入口影子构造 Command，禁止第二次执行 external effect。验收：shadow 等价性报告只读且无副作用。（✅ 2026-11-19 证据：impl server/src/application/compatibility.ts shadow Command 构造 + 只读等价报告（无 external effect port）；test application-compatibility.test.ts "shadow command and report are read-only and do not expose effect ports"；全量 969 tests/5 skip/0 fail；commit 16d66c4）
- [ ] 4.2 M2：canonical read + legacy renderer，补齐旧 HTTP/CLI/MCP aliases。验收：旧客户端字段、状态和 owner scope 兼容测试通过。（2026-11-19 复核改判：canonical read + legacy renderer 的**模块**已实现并有测试，但 live HTTP/CLI/MCP 路由仍未切换到该层，`HTTP server.ts`/`cli.ts` 对 `adapters/*` 与 `ACTION_ALIAS_INVENTORY` 引用数均为 0，故“补齐旧 aliases”未达成，保持未勾。）
- [x] 4.3 M3/M4：按 action feature flag 切换 canonical admission/worker，停止双写。验收：启用/关闭 flag 均不会产生重复通知、Run 或 provider call。（✅ 2026-11-19 证据：impl server/src/application/rollout.ts per-action flag；admission/effect 围栏跨 flag 切换；test application-migration.test.ts "flag on/off shares admission and effect fences without duplicate effects"；全量 969 tests/5 skip/0 fail；commit 16d66c4）
- [x] 4.4 M5：additive schema、checksum、旧 snapshot 幂等 backfill；冲突停止而非覆盖。验收：backfill restart-safe，冲突记录可审计。（✅ 2026-11-19 证据：impl server/src/db/migrate.ts 仅加 checksum 账本条目（无新表/新列，复用 assistant_command_receipts）+ 事务化重启安全 backfill；test application-migration.test.ts "checksum is additive and legacy backfill is restart-safe/idempotent" + "digest/revision conflict stops and records one auditable conflict without overwriting"；全量 969 tests/5 skip/0 fail；commit 16d66c4）
- [x] 4.5 M6：弃用窗口、discovery 标记、只读降级和回滚演练。验收：回滚保留新 canonical revision，unknown 仍可 reconcile。（✅ 2026-11-19 证据：impl server/src/application/rollout.ts 弃用窗口/discovery 标记/只读降级/回滚演练；test application-compatibility.test.ts 弃用标记 + application-migration.test.ts "read-only degraded mode rejects admission and rollback preserves unknown reconcile state"；全量 969 tests/5 skip/0 fail；commit 16d66c4）

## W5 测试与验收证据

- [x] 5.1 单元/contract：canonicalization、digest、schema、error registry、三入口等价性。（✅ 2026-11-19 证据：impl canonicalization/digest/schema/error registry 分布在 application-contracts 与 W1 内核；test application-command-contract.test.ts(3)+canonical-result.test.ts(3)+digest-equivalence.test.ts(3 三入口同 digest)+action-catalog-aliases.test.ts(4)+application-catalog.test.ts(4)；全量 981 tests/5 skip/0 fail）
- [x] 5.2 故障注入：超时、断线、进程退出、重启、外部 409、provider 不可用、审批拒绝。（✅ 2026-11-19 证据：impl server/src/application/recovery.ts 不确定失败映射 + dispatcher 注入失败 handler；test application-failure-injection.test.ts(4)：超时/断连/worker loss/restart→unknown|reconcile_required 且不可重试；外部 409 为不确定效果；dependency_unavailable 可 poll 重试但已脱敏；全量 981 tests/5 skip/0 fail）
- [x] 5.3 安全：owner 隔离、敏感信息脱敏、无 provider payload/raw prompt/绝对路径、Approval guard。（✅ 2026-11-19 证据：impl W1 identity 的 owner 隔离；app result 白名单；W3 approval/confirm digest；test application-identity.test.ts:11 外部 owner 与缺失不可区分；application-safety.test.ts 敏感引用被拒；application-catalog.test.ts:15,21 approval_denied/approval digest mismatch 稳定码；no secrets/paths；全量 981 tests/5 skip/0 fail）
- [x] 5.4 集成：submit → event → receipt 或 unknown → reconcile → final canonical result；证据写入既有 `temp/integration-test-runs/<run-id>/` 且不含 secrets。（✅ 2026-11-19 证据：impl ApplicationDispatcher(PGlite) 与 ReceiptGate(InMemoryRunRepository) 组合；test application-integration-e2e.test.ts(3)：submit→event→outbox 各 1 条→仅 receipt 可结算 succeeded 且 Goal 不变；reject 保持 unsettled；unknown 缺证据仍 insufficient 且不被改成 failed/succeeded）
- [x] 5.5 全部实现门禁：`bun test`、`bun run typecheck`、`bun run check` 和对应 OpenSpec validate；明确不运行 race、不安装依赖、不调用真实付费模型。（✅ 2026-11-19 证据：impl —；test bun run check exit 0（typecheck+oxlint+server 984 tests/5 skip/0 fail+client+go）；bun run db:check 0；4 change strict validate 全 valid；证据包 2026-11-19T01-cp-final）

## 本规格阶段验收

- [x] D.1 创建 proposal、design、tasks 和 `specs/**/spec.md`，不修改已有 source。（✅ 2026-11-19 复核：规格文件已创建且 `openspec validate --strict` exit 0（既有勾选））
- [x] D.2 运行 `openspec validate lares-control-plane-application-v1 --strict --no-interactive` 并记录结果。（✅ 2026-11-19 证据：impl —；test openspec validate lares-control-plane-application-v1 --strict exit 0；baseline 879 pass/0 fail）
