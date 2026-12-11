# 任务：Lares 执行脊柱 v1

> 每一项都附有验收命令，命令与 `package.json` scripts 和 `Taskfile.yml`（`task test` / `task lint` / `task build`）对齐。
> 新增的测试文件放在 `tests/` 下，命名跟现有 `*.test.ts` 一致。集成证据写入 `temp/integration-test-runs/<run-id>/`。
> 全程不运行 race 检测，不调用真实付费模型（网关测试使用本地 fake upstream）。

## W0 收口（= redesign L0，必须最先完成）

- [x] 0.1 后端工作区按 owner 分批提交，提交前先确认没有不属于本线的改动。验收：`git status --short` 输出为空；`task build`（= `bun run check && bun run verify`）全绿
- [x] 0.2 客户端工作区按 owner 分批提交，暂停中的 UI 线另起 change 收口，不混入本线。验收：在 `client/personal-assistant` 下 `bun run verify` 全绿，`git status --short` 为空
- [x] 0.3 已完成的 OpenSpec change 归档。验收：`openspec list` 中不再有全部打勾的 change；对剩下的每个 change 跑 `openspec validate <id> --strict --no-interactive` 均通过
- [x] 0.4 本 change 自检。验收：`openspec validate lares-execution-spine-v1 --strict --no-interactive`

## W1 Event Spine

- [x] 1.1 `assistant.run_event.v1` 类型与 Observation 子类型落库，表上建唯一约束 `(owner, dedupe_key)`，并写 migration 与 checksum。验收：`bun run db:check`；`bun test tests/run-event-spine.test.ts`
- [x] 1.2 实现 slim()，含脱敏、`$WT` 路径改写，正文转 blob。验收：`bun test tests/run-event-slim.test.ts`，需断言事件行中不含 `content`/`oldString`/`newString`/`sk-`/绝对路径
- [x] 1.3 去重与层级覆盖：native > hook > transcript；每个 turn 只有一条 `usage.reported`，并支持 unknown → actual 升级。验收：`bun test tests/run-event-dedupe.test.ts`，需包含「hook + transcript 慢刷不双计」回放用例
- [x] 1.4 Herdr 断开时写 `observability.gap`，transcript 回填缺口，回填窗口 15 分钟，Run 状态保持不变。验收：`bun test tests/run-event-spine.test.ts tests/herdr-core.test.ts`
- [x] 1.5 `/v1/runs/{ref}/events` 投影 `run_event.v1` 视图（包含子 Run），并接入 CLI `run events --events` 与 MCP `pa.execute(run.events)`。验收：`bun test tests/cli-mcp-v4.test.ts tests/agent-teams.test.ts`；`bun run cli -- run events <ref> --json`

## W2 模型凭证网关

- [x] 2.1 在 `CredentialRefProxy` 上扩出 `ModelGateway`：127.0.0.1 随机端口，`gateway.json` 只写 port 和 pid，权限 0600。验收：`bun test tests/model-gateway.test.ts`（断言绑定地址、文件权限、文件中不含 token）
- [x] 2.2 实现 `lares.gateway_token.v1` 签发、TTL、revoke，token 只在内存中保存哈希。验收：`bun test tests/model-gateway.test.ts`（控制面重启后旧 token 返回 401 `token_expired`/`gateway_token_invalid`）
- [x] 2.3 7 个拒绝码按顺序检查，错误体不泄露 key 和上游信息。验收：`bun test tests/model-gateway-deny.test.ts`（每个码一个用例，并对全部错误体断言不含 key 片段）
- [x] 2.4 预算 reserve/settle/release 与 `budget_reserved` 同源，unknown 保留预留到 reconcile。验收：`bun test tests/model-gateway-budget.test.ts tests/fair-queue.test.ts`
- [x] 2.5 usage 回写 `UsageEntry` 和 `usage.reported{source:'native'}`。验收：`bun test tests/model-gateway-budget.test.ts tests/run-event-dedupe.test.ts`
- [x] 2.6 显式凭据导入 `POST /v1/credentials/import`，走 Tier 2 审批，可撤销，不主动扫描。验收：`bun test tests/credential-import.test.ts tests/approval-hardening.test.ts`

## W3 brief.v1 契约

- [x] 3.1 `assistant.brief.v1` 解析：6 个必填段，规范化后算 digest，验收命令走 allowlist。验收：`bun test tests/brief-contract.test.ts`（缺段返回 400 `brief_section_missing`）
- [x] 3.2 brief → Run → WorktreeLease 映射，冲突返回 409 `worktree_lease_conflict`，深度不超过 2。验收：`bun test tests/brief-contract.test.ts tests/worktree-checkpoints.test.ts`
- [x] 3.3 状态机：缺 Receipt 进 `unknown`，三轮红灯进 `needs_owner`，cancel 释放租约和预算。验收：`bun test tests/brief-state.test.ts`
- [x] 3.4 `ExecutionReceipt`：控制面在租约 worktree 里重跑验收命令，exit code 以实测为准，并断言 Goal 状态不变。验收：`bun test tests/brief-receipt.test.ts`
- [x] 3.5 合并：三步门禁 + Tier 2 guard + `--no-ff`；Bypass 只作用于单个 brief、有时效、写审计。验收：`bun test tests/brief-merge.test.ts tests/approval-hardening.test.ts`
- [x] 3.6 brief 挂到 `TeamHandoffPacket`，Playbook stage 可以产出 brief；CLI `brief submit/show` 与 MCP 同源。验收：`bun test tests/cli-mcp-playbooks.test.ts tests/brief-surface.test.ts`；`bun run cli -- brief show <ref> --explain`

## W4 执行器适配层

- [x] 4.1 扩展 `RuntimeDriver` 的可选方法和 capabilities，`probe()` 不允许硬编码 true。验收：`bun test tests/runtime-adapter-contract.test.ts`；`bun run cli -- runtime probe rt_pa_native --json`
- [x] 4.2 为 Codex、Claude、ACP、pa-native 各写一张事件映射 fixture 并做回放测试。验收：`bun test tests/runtime-event-map.test.ts`
- [x] 4.3 审批回传：执行器审批请求转成 `Approval` 并冒泡，decline-with-feedback 触发 steer；禁用 skip-permissions 类启动参数。验收：`bun test tests/runtime-approval-bridge.test.ts`（断言启动参数中不含这类开关）
- [x] 4.4 取消语义：协议取消 → TERM → KILL，返回 `cancelled|unknown`，取消后 revoke token。验收：`bun test tests/runtime-cancel.test.ts`
- [x] 4.5 `scrubEnv()` 统一 env allowlist，父进程 secret 不得泄漏。验收：`bun test tests/runtime-env-scrub.test.ts`
- [x] 4.6 供应链：缺 digest 返回 `artifact_digest_missing`，摘要不符返回 `artifact_digest_mismatch`，不自举运行时，按信任等级 T0/T1/T2 分级。验收：`bun test tests/runtime-supply-chain.test.ts`；`bun run notices`

## W5 本地用量看板

- [x] 5.1 实现 `GET /v1/stats/usage-board`：按 Bot × 日聚合，unknown 单列，`success_rate` 分母为 0 时为 null。验收：`bun test tests/usage-board.test.ts`
- [x] 5.2 支持 CSV/JSON 导出；CLI `stats board` 与 MCP 同源。验收：`bun test tests/usage-board.test.ts tests/cli-mcp-v4.test.ts`；`bun run cli -- stats board --range 7d --json`
- [x] 5.3 零外传检查：依赖树中没有分析 SDK，运行期没有对外 ping。验收：`bun run notices`；`bun test tests/usage-board.test.ts`（拦截 fetch，断言没有任何非 loopback 请求）

## 收尾

- [x] 全量门禁：`task build`
- [x] 集成证据：一次本地 fake upstream 的端到端 brief 运行（launch → events → receipt → 合并审批），证据写入 `temp/integration-test-runs/<run-id>/`
- [x] 本 change 复检：`openspec validate lares-execution-spine-v1 --strict --no-interactive`
