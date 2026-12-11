# 控制面实现任务

- [x] 1.1 建立 Bun/TypeScript owner foundation、AGENTS、README、OpenSpec 和测试入口。
- [x] 1.2 实现 Goal、Observation、Run、Approval、Receipt 的内存 domain model 与状态校验。
- [x] 1.3 实现 deterministic Proactivity Controller、observation dedupe、decision dedupe、cooldown 和无变化 tick 抑制。
- [x] 1.4 实现 Hermes adapter interface 与 deterministic fake adapter，保留 permission_denied、unknown、reconcile 分支。
- [x] 1.5 实现 HTTP API、snapshot、event cursor 和安全的跨用户 404。
- [x] 1.6 添加 domain/API tests，覆盖幂等、跨天状态、重复事件、unknown 和 cursor recovery。
- [x] 1.7 补齐 Approval、Run stop、事件 cursor 读取和 actor-scoped HTTP tests。
- [x] 1.8 添加本地 server entrypoint 和可直接运行的 curl 验证路径。
- [x] 1.9 实现 CompletionEvidence、CommitmentLoop 投影和显式 Goal complete API。
- [x] 1.10 接入真实 Hermes Runs HTTP adapter；缺失凭证、409、非 2xx 和 transport interruption 保持 unknown/reconcile 语义。
- [x] 1.11 提供内网绑定、health/readiness、启动/停止脚本和开发日志路径。
- [x] 1.12 使用 tmux 托管正式开发服务；默认真实 Hermes adapter，fake 仅显式 opt-in。
- [x] 2.1 接入 Drizzle/PostgreSQL，保持同一 repository contract。（✅ 2026-11-19 证据：`server/src/db/client.ts:4-6` 同一 Drizzle client 同时支持 postgres-js 与 PGlite；`src/db/{schema,migrate,runtime-repository,queue-repository}.ts` 为同一 repository contract；已用本地专用 PostgreSQL 17 实测：`docker run -d --name lares-pg-test -p 55440:5432 ... postgres:17`、`DATABASE_URL=$PA_TEST_DATABASE_URL bun run --cwd server db:migrate`，随后 `postgres-cas` 3/3、`postgres-restart-recovery` 1/1、`postgres-async-run-wiring` 4/4 通过。`postgres-all-modules` 的 route policy 重载断言仍失败（`listPolicies(owner).policies.some(p => p.state === 'paused')` 返回 false），保持未勾并记录于本轮实跑结果。）
- [x] 2.4 接入 Herdr projection、client BFF、同源 Web 工作台静态托管和 owner evidence runner。

## Verification

~~~bash
bun test
bun run typecheck
bun run check
openspec validate personal-assistant-control-plane-v1 --strict --no-interactive
~~~
