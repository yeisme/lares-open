status: draft
owner: lares
updated: 2026-11-23
openspec: —

# Lares 目标波次交付证据审计

审计范围是当前 `develop` checkout、`docs/client/design/ui-polish-roadmap.md`、`~/herdr-survey/lares-nextwave-plan.md`、实际源码、提交记录和仓内已有测试文件。本轮只读核查，不执行构建、测试、真实 Provider、付费、部署、攻击或绕过验证。

判定口径如下。

- **已验证**：源码、专门测试或已落盘日志直接覆盖该行为。
- **仅已实现**：源码和测试入口存在，但本轮没有运行结果，或证据只覆盖相邻能力。
- **仍缺**：没有找到对应实现、稳定入口或合同级证据。

## 逐项审计

| 波次 | 项目 | 判定 | 证据 | 最小复跑命令 | 下一波不相交写域 |
|---|---|---|---|---|---|
| P1 | PageBar | 仅已实现 | `packages/ui-kit/src/workspace.tsx:50-104` 有通用 PageBar；多个页面消费。路线图仍把任务板标题迁移列为待做。 | `cd apps/web && bun run test:unit -- tests/unit/workbench-shell.test.tsx` | `apps/web/src/pages/tasks/**` 与任务页测试 |
| P1 | Badge | 仅已实现 | `@pa/ui-kit` Badge 已被 Agents、Cockpit、Run、Media、Commerce 使用；未找到本轮统一尺寸验收日志。 | `cd apps/web && bun run test:unit -- tests/unit/tokens.test.ts` | `apps/web/tests/unit/**` 中 Badge 合同测试 |
| P1 | 每行一个主按钮 | 仅已实现 | 提交 `9943106` 新增 `apps/web/scripts/check-primary-actions.mjs` 并改列表组件；本轮未执行门禁。 | `node apps/web/scripts/check-primary-actions.mjs` | `apps/web/tests/unit/**`，只消费既有脚本 |
| P1 | Guide | 仅已实现 | `apps/web/src/pages/guide/GuidePage.tsx:12-51` 提供 `#/guide`、PageBar、演示数据声明；未找到 guide 专门 E2E/截图证据。 | `cd apps/web && bunx playwright test tests/e2e/guide.spec.ts --reporter=line` | `apps/web/tests/e2e/guide.spec.ts` |
| P2 | 会话 J/K、Enter | 仍缺（Enter 聚焦） | 主控复跑 `session-keyboard-p2` 结果为 1 失败，失败点是 Enter 后 `[data-page-composer]` 未聚焦；日志没有显示 J/K 断言失败。当前只能确认 Enter 聚焦仍缺，不能把问题归因到 J/K。 | `cd apps/web && bunx playwright test tests/e2e/session-keyboard-p2.spec.ts --reporter=line` | `apps/web/src/pages/bots/SessionSidebar.tsx` 与该 E2E |
| P2 | RowKeys 提炼 | 仅已实现 | `apps/web/src/lib/use-triage-list.ts` 与调度台调用路径存在，路线图所说 hook 已有实际代码；本轮没有对应测试通过输出。 | `cd apps/web && bun run test:unit -- tests/unit/triage-list.test.ts` | `apps/web/tests/unit/triage-list.test.ts` |
| P3 | 顶栏分组/窄屏 | 仅已实现 | 路线图列出顶栏右岛分组；提交 `40baa58` 曾修 Hotbar 断点，当前由多处 TopBar 组件组合；本轮未跑响应式 E2E。 | `cd apps/web && bunx playwright test tests/e2e/shell-hud.spec.ts --reporter=line` | `apps/web/tests/e2e/shell-hud.spec.ts` |
| P3 | events_lost 恢复细条 | 已验证 | 提交 `1839c40` 已实现自动重同步后保留恢复横幅；`apps/web/src/context/WorkbenchContext.tsx:243-257,365,494-527` 有 `applyRecoveredSnapshot` 和 events_lost 路径，`apps/web/src/app-shell/AppShell.tsx:347-355` 渲染可按 occurredAt 收起的横幅；`apps/web/tests/unit/recovery-banner.test.ts:8-27` 覆盖保留、改文案和手动重同步清除。主控复跑该单测通过。 | `cd apps/web && bun run test:unit -- tests/unit/recovery-banner.test.ts` | `apps/web/tests/unit/recovery-banner.test.ts`，后续只补 E2E 证据 |
| T6 | media 页面 | 已验证 | 提交 `9e725dc` 新增媒体任务工作区；`apps/web/src/pages/media/MediaJobsPage.tsx:80-106` 消费 list/get 与 `media_job` 更新，候选/采纳逻辑在同文件；主控复跑 media-jobs 单测通过。 | `cd apps/web && bun run test:unit -- tests/unit/media-jobs.test.tsx` | `apps/web/src/pages/media/**` 与 media 测试 |
| T6 | compare_3 / adopt / unknown reconcile | 已验证 | `server/tests/media-v4.test.ts` 覆盖 compare_3、adopt、unknown、reconcile；`apps/web/tests/unit/media-jobs.test.tsx` 覆盖候选采纳和 unknown 单步对账；主控复跑 media-jobs 单测通过。 | `cd apps/web && bun run test:unit -- tests/unit/media-jobs.test.tsx` | `apps/web/tests/e2e/media.spec.ts` |
| T7 | Commerce quote 前置 | 已验证 | 提交 `c0b0ac4` 接入 quote gate；`MediaJobsPage.tsx:146-157` 先 quote，确认后才 submit；`AdaptivePaneDeck.tsx:236-255` 对 crew batch 先 quote，再由确认回调提交；`apps/web/tests/unit/commerce-v4.test.tsx` 覆盖 media 三种类型和 crew batch。主控复跑 commerce-v4 单测通过。 | `cd apps/web && bun run test:unit -- tests/unit/commerce-v4.test.tsx` | `apps/web/src/pages/commerce/**` 与 Commerce 测试 |
| T7 | crew quote / entitlement / packs verify | 部分已验证，仍缺 packs 管理 | `c0b0ac4` 已把 crew render 从直接 `confirmed:true` 改为 quote→`CommerceQuoteDialog`→确认后 `renderCrewBatch`，对应单测已由主控复跑通过；`CommercePage.tsx:15-24` 读取 entitlement 和 quote。当前仍未找到页面级 `patchEntitlement` 或 `packs/verify` 调用，packs/entitlement 管理不能写成完成。 | `cd apps/web && bun run test:unit -- tests/unit/commerce-v4.test.tsx`；缺口核对 `grep -RIn 'patchEntitlement\|packs/verify' src packages/api-client/src` | `apps/web/src/pages/commerce/**`，只补 packs/entitlement 页面 |
| T8 | SSE `media.job.updated` / `pane.deck.updated` | 已验证 | 提交 `d77d7f8`；`apps/web/src/lib/lares-v4-events.ts:4-25` 解析两类事件并按 event_id 去重，Media 与 AdaptivePaneDeck 已订阅；主控复跑 commerce/media/recovery 相关单测共 10 通过，另有 v4 合同测试文件。 | `cd apps/web && bun run test:unit -- tests/unit/frontend-bots-v4-contract.test.ts` | `apps/web/src/lib/lares-v4-events.ts` 与合同测试 |
| T8 | egress 防护 | 已验证 | `apps/web/src/lib/egress-preflight.ts:14-35` 严格校验 verdict；`EgressPreflightPanel.tsx:7-93` 锁屏清空、失败阻断、只允许 clean 且文本一致时复制；主控复跑 v4 相关单测和 iframe 沙箱门禁通过。 | `cd apps/web && grep -RIn 'egress-preflight\|preflightEgress' src tests` | `apps/web/src/pages/office/**` 与 egress 测试 |
| T8 | iframe sandbox | 已验证 | 主控复跑 iframe 沙箱门禁通过；合同 E2E 为 `apps/web/tests/e2e/bots-v4-contract.spec.ts`，实际 UI 组件为 `apps/web/src/pages/office/PluginSandboxFrame.tsx`。 | `cd apps/web && bunx playwright test tests/e2e/bots-v4-contract.spec.ts --reporter=line` | `apps/web/tests/e2e/bots-v4-contract.spec.ts` |
| T1 | ReceiptGate | 仅已实现 | 提交 `41e74dd`；`server/src/run-kernel/receipt-gate.ts:25-97` 校验 command/payload/lease、执行 acceptance、签发 receipt、失败转 unknown/reconcile；`server/tests/receipt-gate.test.ts:21-44` 覆盖核心路径。 | `bun test server/tests/receipt-gate.test.ts server/tests/reconcile.test.ts` | `server/src/run-kernel/**` 与对应测试 |
| T2 | 持久化适配器 | 仅已实现 | `server/src/db/runtime-repository.ts` 提供 Drizzle runtime/queue/projection/event/outbox 适配；`server/src/run-kernel/db-adapter.ts` 接 kernel ports；`server/tests/run-migration.test.ts` 验证 schema/checksum 与重复 admission。双读 shadow 与 rollback 保留 unknown/outbox 缺完整证据。 | `bun test server/tests/run-migration.test.ts server/tests/run-rollback.test.ts server/tests/run-failure-injection.test.ts` | `server/src/db/runtime-repository.ts`、migration/rollback 测试，不能与 T1 共改 run-kernel 类型 |

## 证据边界与下一波拆分

主控本轮已复跑 media-jobs、commerce-v4、recovery-banner 共 10 个单测并全部通过，iframe 沙箱门禁通过。该证据只升级直接覆盖的项目；其余未运行项仍保持原判定。所有 Web 复跑命令均从 `apps/web` 目录执行。

1. P1/P2/P3 UI 验证簇只拥有 `apps/web/tests/unit/**`、shell-hud/session-keyboard E2E 和主按钮脚本证据，不改共享 UI 原语、服务器或其他波次页面。
2. T6/T7/T8 Web v4 簇分别独占 `apps/web/src/pages/media/**`、`apps/web/src/pages/commerce/**`、`apps/web/src/lib/lares-v4-events.ts` 与 office egress/合同测试，不共享 AdaptivePaneDeck.tsx。
3. T1/T2 服务端簇分别独占 `server/src/run-kernel/**` 与 `server/src/db/runtime-repository.ts`/migration 测试。T2 只消费 T1 已冻结的类型，不同时改 `server/src/run-kernel/types.ts`。

## 审计结论

P3 events_lost 已由 `1839c40` 和 `recovery-banner.test.ts` 证实。T6 media、T7 quote→确认→提交、T8 egress/SSE/sandbox 由主控本轮证据升级为已验证。T7 packs/entitlement 管理仍缺。P2 session-keyboard-p2 本轮失败点是 Enter 后 composer 未聚焦，J/K 不能据此判为失败或通过。
