status: draft
owner: agent/lares
updated: 2026-11-23
openspec: —

> **当前状态已迁移**：第二轮对账见 [`spec-status-2026-11-23.md`](./spec-status-2026-11-23.md)。本文件保留 2026-11-21 的历史裁决，不再作为当前剩余任务的计数来源。

# Lares OpenSpec 收口状态

本文件证据等级：仓内源码、测试、提交和真实校验命令。
采集时间：2026-11-21

## 结论

本轮核对 18 个原始未勾项。5 项已实现并补证，2 项拆分出已完成部分，12 个原始条目仍保留未勾；拆分产生的 2 个剩余条目也保留未勾。没有新增作废项。

**spec 现在还剩 13 项真活。** 这些项目都带有可复制验收命令和明确完成判据。部署、真实 WebView、可信反代、live Herdr、真实 Docker 启动和全量 E2E 未用本地 mock 或局部测试替代。

## 18 项裁决表

| # | change / 原任务 | 裁决 | 证据与完成判据 |
|---:|---|---|---|
| 1 | lares-agent-team-ux-v1 1.4 行级 diff 超阈值时启用备用渲染 | 真未做，保留未勾 | 当前只有行级 diff 与性能基准，没有 fallback 分支。验收：bun run --cwd apps/web test:e2e tests/e2e/terminal-perf.spec.ts -g fallback。完成判据：10k 行、30 FPS 长任务超过阈值时切换，阈值内不切换，并记录性能证据。 |
| 2 | lares-agent-team-ux-v1 2.4 提问、接管确认、events_lost 对账 | 拆分：2.4a 已实现，2.4b 真未做 | 2.4a 证据：AgentQuestionCard.tsx:19-107、office-workbench.spec.ts:123-130、herdr-native-session.test.tsx:70-91。2.4b 验收：bun run --cwd apps/web test:unit -- herdr-native-session.test.tsx -t 接管。完成判据：先显示控制者/范围/恢复说明，确认后才调用既有命令，取消不写入。 |
| 3 | lares-agent-team-ux-v1 3.4 成员能力、成员并发、依赖、交接字段 | 已实现，已勾 | server/src/teams/service.ts:83-109、packages/contracts/src/index.ts:1596-1638、server/tests/team-contracts.test.ts:7-48，提交 b25c085。 |
| 4 | lares-agent-team-ux-v1 4.1 AgentBubblePref 坐标与旧 corner 迁移 | 已实现，已勾 | packages/client-core/src/index.ts:794-803,1002-1017、apps/web/tests/unit/agent-bubble-prefs.test.ts，提交 fc710e5。 |
| 5 | lares-agent-team-ux-v1 4.2 Pointer 拖拽、吸附、避让、缩放夹回 | 已实现，已勾 | apps/web/src/app-shell/AgentBubble.tsx:189-249、agent-bubble-position.ts:1-95、apps/web/tests/e2e/agent-bubble-drag.spec.ts，提交 bee2f7c、098ec81。 |
| 6 | lares-agent-team-ux-v1 4.3 方向键、召回、读屏文案 | 已实现，已勾 | AgentBubble.tsx:154-210 与 agent-bubble-drag.spec.ts 的方向键/召回断言，提交 bee2f7c、098ec81。 |
| 7 | lares-agent-team-ux-v1 4.4 浮层层级、enter-only 动效审计 | 已实现，已勾 | agent-bubble-drag.spec.ts 的进场/减少动效/z-40 断言，motion.spec.ts V1/V5/V6，提交 098ec81。 |
| 8 | lares-agent-team-ux-v1 5.4 全量回归 | 真未做，保留未勾 | 验收：bun run --cwd apps/web test:e2e。完成判据：输出 0 failed，每个 skipped 有任务编号和原因，docs/quality-e2e-gaps.md 无未解释失败。当前基线 550 passed、7 failed、13 skipped。 |
| 9 | lares-page-plugin-v1 1.3 插件管理与卸载 | 拆分：列表/启停/隐藏/确认已实现，控制面卸载真未做 | 已实现：PagePluginsPanel.tsx:120-241、page-plugin-management.spec.ts:31-48，提交 036ca4f。剩余验收：bun test server/tests/page-plugin-management.test.ts -t uninstall。完成判据：确认后 DELETE /v1/plugins/:id 成功，行移除，失败保留并显示错误。 |
| 10 | lares-executor-adapters-v1 2.4 scoped gateway token | 真未做，保留未勾 | 本地 boundary 已覆盖 ACP 环境剥离和 fake upstream，但没有每 Run token 注入、生命周期 revoke 或生产 adapter 进程隔离。验收：bun test server/tests/runtime-gateway-boundary.test.ts server/tests/runtime-adapter-run-token.test.ts。完成判据：每 Run 唯一 token，adapter 只收到该 token，settle/cancel/revoke 后失效，生产 adapter 进程网络边界有断言。 |
| 11 | personal-assistant-async-orchestration-v2 合同与迁移第 3 项 | 真未做，保留未勾 | postgres-restart-recovery.integration.test.ts 已有 disposable recovery，proxy/live SSE 仍缺。验收：bun test server/tests/postgres-restart-recovery.integration.test.ts server/tests/auth.test.ts && PA_AUTH_MODE=proxy bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g recovery。完成判据：正式 recovery 记录含 restart、可信反代 owner、断线后 cursor replay 三项 live 证据。 |
| 12 | personal-assistant-async-orchestration-v2 worker crash、Herdr disconnect/reconcile | 真未做，保留未勾 | herdr-core.test.ts:143-187 只是本地断连/process lost。验收：bun test server/tests/herdr-core.test.ts && PA_LIVE=1 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g reconcile。完成判据：live socket 断开不把 Run 变成成功，页面只给对账，恢复按最后 cursor 续传且不重复派发。 |
| 13 | personal-assistant-desktop-first-run-v1 3.2 真实 WebView 与 remote server | 真未做，保留未勾 | proposal.md:16 明确未做真实 MyGo WebView/deployed server。验收：cd desktop && CGO_ENABLED=0 go test ./... && cd .. && bunx playwright test apps/web/tests/e2e/session-auth-live.spec.ts -g first-run。完成判据：真实 WebView 可选远端，origin 校验拒绝凭据/path/query，探针错误稳定，remote health/readiness 与登录门联通。 |
| 14 | personal-assistant-intranet-mvp-v1 2.3 trusted proxy identity | 真未做，保留未勾 | auth.test.ts:10-18 只覆盖本地语义，live 仍是 dev_owner。验收：PA_AUTH_MODE=proxy PA_LIVE_INTRANET=1 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts -g proxy。完成判据：伪造 X-User-Ref 被忽略，trusted proxy 注入 owner，snapshot/SSE/写操作 owner 一致，缺身份 fail-closed。 |
| 15 | personal-assistant-public-face-v1 3.5 真实 image build 与 compose up | 真未做，保留未勾 | 验收：docker build -t lares:spec-tighten . && docker compose config && docker compose up -d && curl -fsS http://127.0.0.1:8787/healthz && docker compose down -v。完成判据：镜像构建、app/postgres health、healthz/readiness 均成功，关闭无残留。 |
| 16 | personal-assistant-social-workos-backend-v2 1.8 GenUI/canvas/Tier 2 写回门 | 真未做，保留未勾 | 已做 proposal/SSE/If-Match accept/reject：server/src/social/canvas.ts:118-148、server/tests/social/workos.test.ts:10-35、canvas-sse.test.ts。验收：bun test server/tests/social/workos.test.ts server/tests/social/canvas-sse.test.ts server/tests/social/tier2-writeback.test.ts。完成判据：digest/ETag 不一致拒绝，批准后一次性写回且可幂等重放，SSE 只给 owner refs/counts。 |
| 17 | personal-assistant-social-workos-backend-v2 1.12 live integration | 真未做，保留未勾 | 已有 Vite 4248 → 28878 的 11/11 与 PostgreSQL parity。验收：PA_LIVE_INTRANET=1 PA_LIVE=1 PA_E2E_PORT=4248 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts apps/web/tests/e2e/social-workos-live.spec.ts -g A/X。完成判据：A/X 键盘、部署后 cursor replay、live Gateway/Herdr 断线恢复全部通过。Hermes 按 proposal 已砍范围处理。 |
| 18 | personal-assistant-social-workos-surfaces-v2 6.4 live integration | 真未做，保留未勾 | 已有 HTTP accept/reject、11/11 和 Axe。验收：PA_LIVE_INTRANET=1 PA_LIVE=1 PA_E2E_PORT=4248 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts apps/web/tests/e2e/social-workos-live.spec.ts -g A/X。完成判据：真实 A/X、部署后 cursor replay、断线续传通过，1440/390 明暗无 serious/critical Axe。 |

## 作废范围裁决

本轮没有项目满足“已作废/被取代”的证据门槛，因此作废项为 0。没有向任何 proposal/design 添加虚构的作废结论，也没有从原未完成清单静默删除 Hermes 以外的能力。Hermes 的既有决定仍保留在 personal-assistant-async-orchestration-v2/proposal.md 与 personal-assistant-social-workos-backend-v2/proposal.md 的「已砍范围」中，替代路径是 Herdr + ACP。

## Agent Team UX 八项与新载体的关系

- 1.4 终端 fallback：园区/工坊没有取代终端性能门，仍是真活。
- 2.4 原生会话：团队管理抽屉提供入口，但不等于接管确认，已拆成已完成提问/对账与剩余接管确认。
- 3.4 projection 字段：泳道、团队抽屉和园区都消费同一 projection，服务端字段已实现，不需要另造模型。
- 4.1–4.4 悬浮球：已交付 AgentBubble 直接满足原规格，更新为已实现，提交/测试见表中证据。
- 5.4 全量回归：园区和工坊的局部 E2E 不能替代全量 Playwright，仍是真活。

## 裁决规则

- 已实现：必须同时有可定位源码、测试名或命令、必要时提交 SHA。
- 作废：必须在 proposal/design 中有原计划、否决日期、替代者和原因。本轮无新增作废项。
- 真未做：保留方括号未勾，命令必须可复制，完成判据必须能由输出或断言判定。
- 并行工作树改动不作为本轮证据，也不被本轮提交触及。
