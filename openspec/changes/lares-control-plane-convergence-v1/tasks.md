# 任务：Lares 控制面收敛与非 Git 运行内核 v1（Wave 16 / P2）

按 M1 排期严格拆分为 6 个有界子 PR（`W16-1`、`W16-2a`、`W16-2b`、`W16-3`、`W16-4a`、`W16-4b`），每个子 PR 提交前必须设置 `LARES_WRITE_SCOPE` 且严格控制暂存路径 **`<= 50`**。所有 Go 验证严禁使用 `-race`（统一 `CGO_ENABLED=0 go test -count=1 ./...`）。**Wave 16 波次内串行合入规则**：`W16-1`、`W16-2a`、`W16-3` 与 `W16-4b`（待 `W16-4a` 就绪后）可并行开发，但因共享修改 `server/src/proactive/workflow-engine.ts`（`W16-1` vs `W16-2a`）、`server/src/main.ts`（`W16-1` vs `W16-2a` vs `W16-4b`）与 `server/src/http/server.ts`（`W16-1` vs `W16-2a` vs `W16-3` vs `W16-4b`），合入 `develop` 时必须严格按 **`W16-1` → `W16-2a` → `W16-3` → `W16-4b`** 串行 rebase 与合并。

---

## W16-1：非 Git `RunKernel`、`RunCheckpointStore` 与 `HerdrReconcilePort` 重构

- **前置依赖**：`W15B-1`（`FleetHerdrCoreClient` DB 持久化）、`W15B-2`（`@pa/contracts`）；Wave 16 内为共享文件 `server/src/proactive/workflow-engine.ts`、`server/src/main.ts`、`server/src/http/server.ts` 的首合入 PR（先于 `W16-2a` 与 `W16-3` 合入）
- **`LARES_WRITE_SCOPE`**：`server/src/run-kernel,server/src/core.ts,server/src/main.ts,server/src/http/server.ts,server/src/runtime/worktree.ts,server/src/proactive/workflow-engine.ts,server/src/db,server/tests,packages/contracts/src`（预估 ~25 路径，`<= 50`）

- [ ] `W16-1.1` **泛化 5 类 `ExecutionLease` 与 5 类 `VerificationStrategy`**：升级 `server/src/run-kernel/{types.ts,ports.ts,receipt-gate.ts}` 及 `packages/contracts/src/` 关联类型，支持 `control_plane_memory`、`artifact_sandbox`、`connector_session`、`remote_pty`、`host_worktree` 租约与 `structured_output_schema`、`tool_receipt`、`api_assertion`、`human_attestation`、`worktree_command` 策略；非 `host_worktree` 租约免除 `local_dir` 校验，租约缺失/过期或超时统一置 `unknown` + `reconcile_required`，`ExecutionReceipt` 携带 `lease_kind` 与 `verification_strategy` 且不直接完结 `Goal`。
- [ ] `W16-1.2` **重构 `HerdrReconcilePort`（零 `hc` 标签依赖）**：改造 `server/src/run-kernel/herdr-reconcile.ts`（并核对 `server/src/main.ts:79` 注入），取消对虚构 `terminal.labels`（`pa_run`/`settled`/`effect`）的读取，改查持久化 DB `(run_ref, command_ref)` 绑定 + `FleetHub` 只读 `session.snapshot` + `node/internal/sessionlog` 增量日志，断连或无证据返回 `insufficient`。
- [ ] `W16-1.3` **接入 `RunCheckpointStore` 并收敛三套检查点**：将 `RunCheckpointStore`（`server/src/run-kernel/checkpoint.ts`）注入 `ControlPlane`（`server/src/core.ts:1023`）主执行循环每轮写盘，落实 `409 checkpoint_conflict`、fork 幂等与恢复期未确认 `tool_ledger` 围栏；将 `ProactiveWorkflowEngine.openCheckpoint`（`server/src/proactive/workflow-engine.ts:78-123`）转为 `ApprovalGate`（保留 `HARD_STOP` 与 `resolutionId` 幂等）；将 `WorktreeManager.createCheckpoint`（`server/src/runtime/worktree.ts`）降级为 `host_worktree` 可选钩子并移除 `core.ts:7493-7573` 非 Git Run 自动创建 `ws_personal_assistant` worktree 租约；修正 `http/server.ts:150,325,364-394,995-1007` 路由分发。
- [ ] `W16-1.4` **单元/集成测试与门禁证据**：在 `server/tests/` 补齐非 Git `ExecutionReceipt` 签发、`HerdrReconcilePort` 无 `hc` 标签对账、`409 checkpoint_conflict`、fork 幂等、崩溃 `tool_ledger` 围栏与 `HARD_STOP` 拦截测试；执行 `bun run db:check && bun run db:migrate && bun run test:server && bun run verify`（验证 `temp/integration-test-runs/<run-id>/summary.json` `"status": "passed"`）。

---

## W16-2a：统一 `TriggerDispatcher` 与 `AutomationPage` 收口

- **前置依赖**：`W15B-1`（共享 `server/src/main.ts`）、`W15B-4`（`5+1` IA `/agents?view=automation`）、`W15B-5b`（共享 `apps/web/src/pages/agents/`）；Wave 16 内须在 `W16-1` 之后串行合入共享文件 `server/src/proactive/workflow-engine.ts`、`server/src/main.ts`、`server/src/http/server.ts`（并先于 `W16-3` 合入 `server/src/http/server.ts`）
- **`LARES_WRITE_SCOPE`**：`server/src/runtime/scheduler.ts,server/src/routines,server/src/events,server/src/proactive,server/src/main.ts,server/src/http/server.ts,packages/api-client/src,apps/web/src/pages/automation,apps/web/src/pages/agents,server/tests`（预估 ~24 路径，`<= 50`）

- [ ] `W16-2a.1` **收敛 4 套调度循环为 `TriggerDispatcher`**：合并 `server/src/runtime/scheduler.ts`、`server/src/routines/`、`server/src/events/` 与 `server/src/proactive/trigger-scheduler.ts` 为单一持久化 `TriggerDispatcher`，支持 `cron`（IANA 时区与 DST 感知）、`once`、HMAC `webhook`、`domain_event`；实现 Zero-LLM `no_agent` 确定性探针模式、时间桶幂等 `${trigger_ref}:${bucket_iso}`、Quiet Hours（`drop`/`queue_until_end`/`urgent_hard_stop_only`）、指数退避与 DLQ 重放拦截（`reconcile_required` 抛出 `409 reconcile_required`）；并在 `routines/{service,orchestrator,budgets}.ts`、`runtime/scheduler.ts`、`events/routes.ts` 保留 `routinesFor`/`budgetsFor`/`stagedFor`/`startScheduler`/`agentEventsFor` 兼容门面。
- [ ] `W16-2a.2` **补齐 Automation Transport 并消除 12 处裸 `fetch()`**：在 `@pa/api-client` 新增 `packages/api-client/src/automation-api.ts [NEW]`（导出至 `packages/api-client/src/index.ts`，返回 `TransportResult<T>`）；替换 `apps/web/src/pages/automation/automation-types.ts:665-922` 全部 12 处裸 `fetch()`；将有效领域卡片（`IntentContract`、`ApprovalGate`、结果报告）收归 `/agents?view=automation`（`AutomationPage`）。
- [ ] `W16-2a.3` **单元/集成测试与样式/构建门禁**：在 `server/tests/` 新增 IANA/DST cron、Zero-LLM `no_agent` 零 Token 触发、时间桶去重与 DLQ `409 reconcile_required` 测试；确认 `rg -n "\bfetch\(" apps/web/src/pages/automation/automation-types.ts` 为空；执行 `node scripts/check-ui-selectors.mjs && bun run typecheck && bun run test:server && bun run test:client`。

---

## W16-2b：删除 24 文件 `proactive/components/` 死外壳

- **前置依赖**：`W16-2a`（且要求 Wave 15B `W15B-5b` 对 `OutcomeReportPanel.tsx` 的任务树引用迁移与 `W15B-6` 物理删除 `components/todo/` 均已先合入，避免跨波次删除冲突）
- **`LARES_WRITE_SCOPE`**：`apps/web/src/features/proactive/components,apps/web/tests`（预估 ~30 路径，`<= 50`）

- [ ] `W16-2b.1` **物理删除未挂载目录**：删除 `apps/web/src/features/proactive/components/` 全部 24 个文件（14 个顶层文件 + `checkpoint-views/` 下 10 个文件）。
- [ ] `W16-2b.2` **迁移 5 个关联单元测试与 E2E 路由**：更新 `apps/web/tests/unit/{proactive-report-panel,proactive-intent-card,proactive-components,proactive-triggers,proactive-checkpoint-panel}.test.tsx` 指向 `/agents?view=automation` 与共享组件，同步更新 `apps/web/tests/e2e/proactive-governance.spec.ts`（将 `#/quests?tab=decide` 迁至 `#/inbox`、`#/quests?tab=routines` 迁至 `#/agents?view=automation`），确认 `rg -n "features/proactive/components" apps/web` 为空。
- [ ] `W16-2b.3` **全量门禁验证**：执行 `node scripts/check-ui-selectors.mjs && bun run verify`，确认 `temp/integration-test-runs/<run-id>/summary.json` 输出 `"status": "passed"`。

---

## W16-3：统一 `ChannelGateway` + `ConnectorRegistry` 与 `/connectors` / `/inbox` 收口

- **前置依赖**：`W15B-3`（`ConnectorsTransport`）、`W15B-4`（`5+1` IA `/connectors` 与 `/inbox`）；Wave 16 内须在 `W16-1`、`W16-2a` 之后串行 rebase 并合入共享文件 `server/src/http/server.ts`
- **`LARES_WRITE_SCOPE`**：`server/src/connectors.ts,server/src/connectors-office,server/src/channels,server/src/http/server.ts,server/tests,packages/api-client/src/inbox-api.ts,apps/web/src/pages/system,apps/web/src/pages/connectors,apps/web/src/components/inbox,apps/web/src/components/office/NeedsYouStrip.tsx,apps/web/src/pages/bots/InboxView.tsx,apps/web/tests`（预估 ~39 路径，`<= 50`）

- [ ] `W16-3.1` **合并 3 套连接器/渠道栈与修复 `/v1/connectors`**：收敛 `server/src/connectors.ts`、`server/src/connectors-office/`、`server/src/channels/` 为 `ChannelGateway` + `ConnectorRegistry`（保留兼容重导出门面服务 `office-bridge.ts`、`social/browser-copilot.ts`、`push/`、`packs/`、`steward/`、`core.ts`、`main.ts`）；严格对齐 `packages/contracts/src/connectors-v2.ts:21-33` 10 态 `CONNECTOR_HEALTH_STATES`；修复 `server/src/channels/connector-routes.ts:61` 混拼 `[...control.listConnectors(owner), ...items]` 与 `server/src/http/server.ts:1374-1388` 分发冲突；移除 `connectors-office/index.ts:85-89` 硬编码 `'not_configured'`。
- [ ] `W16-3.2` **升级可配置 `dlp_mode`、保留 `egress.ts` SSRF 与 429 熔断**：以按连接器可配置的 `dlp_mode`（`count_only | redacted_summary | scoped_full`）取代 `channels/service.ts:5` 硬编码仅计数锁，并强制 `control.store.deviceLocked === true` 时退回 `count_only`；保持 `channels/egress.ts` `resolveSafeOutboundUrl` / `pinnedOutboundRequest` DNS pinning 与生产环境禁私网规则；落盘 429 熔断与超时/5xx 转 `unknown` + `reconcile_required` 语义。
- [ ] `W16-3.3` **收敛前端 `/connectors` 与 `/inbox`**：将 `apps/web/src/pages/system/` 重复的 `ConnectorsPanel.tsx`、`ChannelsPanel.tsx`、`TelegramBridgePanel.tsx` 收归 `/connectors`（`SystemPage.tsx` 仅留摘要跳转，同步更新 `apps/web/tests/e2e/channels.spec.ts`）；在 `packages/api-client/src/inbox-api.ts` 补齐 `postInboxAction` 与 `/v1/inbox` 传输方法，消除 `OmnichannelInbox.tsx` L68 与 L377 全部裸 `fetch('/v1/inbox...')` 并改用 `@pa/api-client` 作为 `/inbox` 唯一主界面，保留 `apps/web/src/pages/bots/InboxView.tsx` 与 `apps/web/src/components/office/NeedsYouStrip.tsx`（含 `NeedsYouChip` / `PendingQuestionChip` / `memoryVisibleUnderLock`）作为指向 `/inbox` 的薄兼容嵌入组件。
- [ ] `W16-3.4` **测试与全量门禁**：在 `server/tests/` 与 `apps/web/tests/` 补齐纯净 `/v1/connectors` 响应、10 态 `CONNECTOR_HEALTH_STATES`、SSRF 私网阻断、429 熔断、`deviceLocked -> count_only` DLP 降级与 `/inbox` 收口测试；确认 `rg -n "\bfetch\(" apps/web/src/components/inbox/OmnichannelInbox.tsx` 为空；执行 `node scripts/check-ui-selectors.mjs && bun run verify`（`"status": "passed"`）。

---

## W16-4a：模块化拆分 7,837 行 `server/src/core.ts`

- **前置依赖**：`W16-1`
- **`LARES_WRITE_SCOPE`**：`server/src/core.ts,server/src/goals,server/src/runs,server/src/subagents,server/src/approvals,server/tests`（预估 ~24 路径，`<= 50`）

- [ ] `W16-4a.1` **新建四域模块并迁移逻辑**：创建 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`，按领域边界分别承接 `ControlPlane` 的 Goal 生命周期与 `CompletionEvidence`、Run 调度/对账/检查点、Subagent 派发/树/交接、ActionIntent/Approval/Proposal 逻辑，域间通过显式端口注入避免循环依赖。
- [ ] `W16-4a.2` **降级 `core.ts` 为薄兼容门面并验证**：在 `server/src/core.ts` 保留全部既有公共类型与 `ControlPlane` 方法签名委托给上述四域；在 `server/tests/` 新增模块化边界与门面兼容性回归测试；执行 `bun run typecheck && bun run test:server`。

---

## W16-4b：`AgentTeam` + `GroupThread` 收敛、去研发化与垂直特性开关隔离

- **前置依赖**：`W16-4a`（且要求 Wave 15B `W15B-4` 对 `apps/web/src/App.tsx` 的 `5+1` 过渡路由调整与 `W15B-5b` 对 `BotTasksTab.tsx` 的迁移均已先合入，避免跨波次修改冲突；Wave 16 内修改 `server/src/main.ts` 与 `server/src/http/server.ts` 须在 `W16-3` 后串行合入）
- **`LARES_WRITE_SCOPE`**：`server/src/team-playbooks.ts,server/src/teams,server/src/social,server/src/commerce,server/src/media,server/src/scenarios,server/src/http,server/src/cli.ts,server/src/mcp.ts,server/src/main.ts,server/tests,apps/web/src/pages/bots,apps/web/src/App.tsx,apps/web/tests/unit/agent-assisted-dialogs.test.tsx`（预估 ~30 路径，`<= 50`）

- [ ] `W16-4b.1` **合并 `teams/` + `social/` 与去研发化**：将 `teams/` 与 `social/` 核心协同收敛为 `AgentTeam` + `GroupThread`（保留 `/standup`/`/handoff`/`/debate`/`OrgSpace`），并在原目录保留兼容重导出门面保障 `bots/continuity.ts`、`cli.ts`、`contracts/lares-bot.ts`、`core.ts`、`demo-live.ts`、`demo.ts`、`http/server.ts`、`main.ts`、`mcp.ts`、`panes/index.ts`、`queue/admission-boundary.ts`、`routines/orchestrator.ts`、`routines/setup-routes.ts`、`scenarios/index.ts` 等 14 个次级调用方 100% 类型安全；在 `server/src/team-playbooks.ts` 将 `herdr_template` 与 `worktree_mode` 改为可选字段，解除 `server/src/teams/from-playbook.ts:15-25` 的 4 研发席位锁死并支持通用编队角色。
- [ ] `W16-4b.2` **默认关闭垂直特性开关**：为 `server/src/{commerce,media,scenarios}/` 在 `http/server.ts:1485-1492`、`cli.ts`、`mcp.ts` 与 `main.ts` 增加 `LARES_ENABLE_VERTICAL_MODULES` 特性开关（默认关闭），确保默认状态下不注册垂直 HTTP 路由、CLI 子命令或 MCP 工具/资源。
- [ ] `W16-4b.3` **合并前端 Bots & Teams 管理页面**：合并 `apps/web/src/pages/bots/BotsManagePage.tsx` 与 `TeamsManagePage.tsx`，删除重复的 `apps/web/src/pages/bots/BotManagement.tsx` 并移除 `BotsPage.tsx:1577` 嵌入引用；同步更新 `apps/web/src/App.tsx` 与 `apps/web/tests/unit/agent-assisted-dialogs.test.tsx`。
- [ ] `W16-4b.4` **只读文档对齐校验与全量终态验收**：只读核验受影响的架构/状态文档（如 `docs/architecture/lares-wave15-plus-production-plan.md`）路径与门禁契约无漂移（不在 `W16-4b` 内修改 `docs/`，文档实施状态勾选留待独立文档 PR 或 Wave 18 `W18-4`），并执行 `node scripts/check-docs.mjs`、`node scripts/check-ui-selectors.mjs`、`bun run db:check && bun run db:migrate` 及 `node scripts/run-verification.mjs`（`bun run verify`），确认 `temp/integration-test-runs/<run-id>/summary.json` 输出 `"status": "passed"`（全程严禁 `-race`）。
