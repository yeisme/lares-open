# 任务

- [x] 1.1 [BACKEND] 增加 Drizzle/PostgreSQL schema、迁移脚本和 JSONB 状态快照 repository。
- [x] 1.2 [BACKEND] 保留 Memory Store 测试路径，接入 PostgresStore 启动恢复与优雅持久化。
- [x] 1.3 [BACKEND] 增加 proxy/dev_owner 身份解析和 production fail-closed 规则。
- [x] 1.4 [BACKEND] 增加 `/readyz` 检查、capabilities runtime metadata 和数据库脚本。
- [x] 1.5 [BACKEND] 增加后台 scheduler，执行 tick、unknown reconcile 和优雅停止。
- [x] 1.6 [BACKEND] 修复真实 Hermes unknown 不得被本地无凭证逻辑伪造为 completed。
- [x] 1.7 [TEST] 增加认证、序列化恢复、scheduler focused tests。
- [x] 2.1 [INTEGRATION] 使用 disposable PostgreSQL 完成真实连接、迁移和重启恢复证据。（2026-11-13：临时 PostgreSQL 15.19 端口 55439 完成 `db:migrate`、`db:check` 与 `postgres-cas` / `postgres-restart-recovery` / `postgres-all-modules` 5/5 通过）
- [x] 2.2 [INTEGRATION] 连接 Hermes sandbox/mock，验证 timeout、409、reconcile 和 stop 语义。（`tests/hermes-adapter.test.ts`、`tests/control.test.ts`、`tests/http.test.ts`）
- [ ] 2.3 [INTEGRATION] 使用真实反向代理身份完成 Web 工作台垂直切片验收。验收：`PA_AUTH_MODE=proxy PA_LIVE_INTRANET=1 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g 'proxy|owner|recovery'`；完成判据：客户端伪造 `X-User-Ref` 被忽略，可信反代注入 owner，Web snapshot/SSE/写操作使用同一 owner，缺可信身份返回 fail-closed 错误。当前只有 dev_owner/PGlite 与本地 auth 单测证据。

## 验证

```bash
bun run typecheck
bun test
bun run check
bun run db:check
bun run verify
```

不得运行 race 检测。
