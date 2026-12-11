status: draft
owner: agent/lares
updated: 2026-11-23
openspec: —

# Lares OpenSpec 第二轮对账

本文件更新 `docs/design/spec-status-2026-11-21.md` 的当前状态。只记录本轮从仓内源码、测试、提交历史和既有文档直接核实的事实。按任务纪律，本轮没有运行构建、Playwright 或 verify。

## 结论

本轮重点核实 `lares-agent-team-ux-v1` 的 7 项。4 项已实现并补勾，1 项保持未验证，2 项保持未实现。上一轮 13 项真活中，页面插件卸载已由提交 `20c8ffc` 收口，因此当前仍有 **12 项真活**。本轮补勾的 6.1–6.4 原本已在上一轮汇总表中判定为已实现，但此前 `tasks.md` 的复选框没有同步。

6.1、6.2、6.3、6.4 的实现证据已经足够，不能继续以“未勾”表示。5.4 的全量回归仍不能勾选。此前历史基线是 550 passed、7 failed、13 skipped，本轮没有重跑该命令，且当前工作区仍有并行改动，因此保留待验证。

## 本轮裁决表

| 项目 | 裁决 | 证据 | 更新动作 |
|---|---|---|---|
| `lares-agent-team-ux-v1` 1.4 备用渲染 | 真未做 | `openspec/changes/lares-agent-team-ux-v1/design.md:89` 仍把备用方案写成性能超阈值后的未来选择。当前代码与 `apps/web/tests/e2e/terminal-perf.spec.ts` 没有 fallback 分支或对应断言。 | 保留未勾，改写为可执行条目 |
| 2.4b 接管二次确认 | 真未做 | `apps/web/src/pages/fleet/HerdrNativeSession.tsx:285-297` 只有终端入口，`:252-264` 只有 reconnect。原生会话没有接管按钮、确认范围或控制面写入。`openspec/changes/lares-agent-team-ux-v1/specs/herdr-native-session-view/spec.md:38-50` 仍要求该能力。 | 保留未勾，改写为可执行条目 |
| 5.4 全量回归 | 待验证，不能勾 | 历史真实基线见 `docs/quality-e2e-gaps.md:32-41`，为 550 passed、7 failed、13 skipped。本轮纪律禁止运行 Playwright，故没有新的 0 failed 证据。 | 保留未勾，写明当前基线和待验证命令 |
| 6.1 令牌化 | 已实现 | `docs/adr/0002-accent-color.md:8-24` 固定 #0A84FF、Agent 身份色和状态色边界。`apps/web/src/styles/tailwind.css:72-74,161-163` 与 `packages/tokens/src/colors.ts:63-65,150-152` 提供主令牌来源。`packages/tokens/tests/tokens.test.ts:5-20` 检查 CSS 主令牌和已删除 `wb-*` 变量。提交 `6a4fc76` 完成统一强调色，提交 `4e32ec8` 删除工坊平行色板。 | 勾选 `[x]` |
| 6.2 Workbench 转正 | 已实现 | `apps/web/src/App.tsx:33,76` 注册 `/workbench`。`apps/web/src/app-shell/scenes.ts:33-48,81-94` 将内置工坊放进 Work 组，且保持 `SCENES` 兼容边界。`apps/web/tests/unit/scenes-navigation.test.ts:5-15` 断言深链、父组和首位入口。提交 `6add8d1`、`3ca6e05`。 | 勾选 `[x]` |
| 6.3 三镜头 | 已实现 | `apps/web/src/pages/workbench/stage/Lenses.tsx:5-30` 定义 village/distill/loom/rhythm 镜头和切换。`apps/web/src/pages/workbench/stage/Stage.tsx:224-260` 共享 `pinnedRef`/`focusRef` 并只切换镜头组。`apps/web/tests/unit/workbench-shell.test.tsx:128-147` 与 `apps/web/tests/unit/workbench-atelier.test.tsx:114-131` 覆盖镜头切换、共享选择和重挂载保持。提交 `1c81c72`、`45a219d`。 | 勾选 `[x]` |
| 6.4 遥测 | 已实现 | `apps/web/src/pages/workbench/workbench-model.ts:320-485` 定义 `QUANTITY_SOURCES`、`traceQuantities`、事件字段和详情。`apps/web/src/pages/workbench/stage/TraceLayer.tsx:46-59,153-178,267-297` 实现 null/空数组文本、hover 溯源、键盘打开与反向高亮。`apps/web/tests/unit/workbench-trace.test.ts:32-60` 覆盖事件字段和版本匹配，`apps/web/tests/e2e/workbench-telemetry.spec.ts:16-123` 有 10 个遥测场景。提交 `2e929c8`、`22f6921`。 | 勾选 `[x]` |

## `lares-agent-team-ux-v1` tasks 更新后的 7 项

- [ ] **1.4 备用渲染**。当前只有行级 diff、虚拟化和性能测量，未发现超阈值切换实现。待完成命令：
  `bun run --cwd apps/web test:e2e tests/e2e/terminal-perf.spec.ts -g 'fallback|长任务|10k'`。完成判据是 10k 行、30 FPS 在超阈值时出现可观测 fallback，阈值内不切换，并保存性能证据。
- [ ] **2.4b 接管二次确认**。先在 `HerdrNativeSession` 增加控制者、范围、恢复说明和确认前状态，再调用既有控制面命令。待完成命令：
  `bun run --cwd apps/web test:unit -- herdr-native-session.test.tsx -t '接管|确认' && bunx playwright test apps/web/tests/e2e/office-workbench.spec.ts -g '接管'`。
- [ ] **5.4 全量回归**。历史基线为 550 passed、7 failed、13 skipped，本轮未运行。待完成命令：
  `bun run --cwd apps/web test:e2e`。完成判据是 0 failed，所有 skipped 有任务编号和原因，`docs/quality-e2e-gaps.md` 没有未解释失败。
- [x] **6.1 令牌化**。ADR、CSS 主令牌、TS token 镜像和 token 负断言已存在，`wb-*` 平行色板已由 `4e32ec8` 删除。专项验证命令待机器空闲时运行：
  `node apps/web/scripts/check-ui-selectors.mjs && bun test packages/tokens`。
- [x] **6.2 Workbench 转正**。`/workbench`、Work 组内置入口、SCENES 边界和导航单测均有证据。
- [x] **6.3 三镜头**。village/distill/loom/rhythm 共享 `focusRef`/`pinnedRef`，单测覆盖镜头切换和重挂载。
- [x] **6.4 遥测**。物理量、事件字段、hover/键盘溯源、版本匹配和 null 语义均有源码与测试证据。

## 其余 change 的抽查结果

| change / 条目 | 裁决 | 证据与处理 |
|---|---|---|
| `lares-page-plugin-v1` 1.3b 控制面卸载 | 已经在前一轮后勾选，本轮不重复改动 | `openspec/changes/lares-page-plugin-v1/tasks.md:17-18` 已写 `[x]`，提交 `8f0f49c` 和 `20c8ffc`。 |
| `lares-executor-adapters-v1` 2.4 | 真未做，保留未勾 | `tasks.md:23` 明确缺 Run scoped token 注入、生命周期 revoke 和生产 adapter 网络隔离，不能用 `runtime-gateway-boundary.test.ts` 的局部证据替代。 |
| `personal-assistant-async-orchestration-v2` restart/proxy 与 Herdr disconnect | 部分实现，保留未勾 | `tasks.md:7,30` 已写本地 restart/socket 证据，剩余是真实 proxy、live SSE cursor 和 live Herdr 对账。 |
| `personal-assistant-intranet-mvp-v1` 2.3 | 真未做，保留未勾 | `tasks.md:12` 仍要求真实可信反代 owner 注入和 live Web 垂直切片。 |
| `personal-assistant-public-face-v1` 3.5 | 真未做，保留未勾 | `tasks.md:16` 仍只有静态 Dockerfile/Compose 证据，要求真实 image build、healthz 和 compose 生命周期。 |
| `personal-assistant-social-workos-backend-v2` 1.8 | 部分实现，保留未勾 | `tasks.md:10` 已有 proposal/SSE/hunk If-Match，缺 tier2-writeback 专项测试和幂等写回证明。 |
| `personal-assistant-social-workos-backend-v2` 1.12 | 部分实现，保留未勾 | `tasks.md:14` 已有 Vite 11/11 与 PostgreSQL parity，缺真实 A/X、部署后 cursor replay、Gateway/Herdr 断线恢复。 |
| `personal-assistant-social-workos-surfaces-v2` 6.4 | 部分实现，保留未勾 | `tasks.md:32` 已有 HTTP accept/reject、11/11 和 Axe，缺 live A/X、cursor replay、断线续传。 |
| `lares-proactive-agent-v1` 未勾项 | 本轮不改裁决 | 该 change 最近已有独立 spec 与 protocol delta 对账，剩余项仍按其 `tasks.md` 的真实依赖保留。 |

## 当前剩余真活

本轮按当前仓内任务清单核对出 12 项真活。按执行边界分组：

1. **Agent Team UX 2 项**：1.4 备用渲染、2.4b 接管二次确认。
2. **全量回归 1 项**：5.4，当前仅有旧基线，必须重新运行并解释失败。
3. **运行/部署/可信边界 9 项**：executor scoped token、async restart/proxy/disconnect、真实 WebView、trusted proxy、真实 Compose、Social WorkOS Tier 2 writeback、Social WorkOS backend live integration、Social WorkOS surfaces live integration。

“已实现”只表示当前源码和专项测试满足条目语义，不等于本轮重新运行了构建或浏览器命令。5.4 明确保留未勾，因为没有新的 0 failed 证据。

## 作废范围

本轮没有新增作废项。Hermes 仍按既有 proposal/design 的已砍范围处理，不从剩余真活中静默删除。

## 裁决规则

- 已实现：必须有可定位源码、测试名或提交 SHA。
- 部分实现：把已做和剩余验收分开，原条目保持未勾。
- 真未做：保留 `[ ]`，验收命令必须可复制，完成判据必须可由输出或断言判定。
- 待验证：没有本轮真实命令输出时不勾选，尤其是全量回归、live、部署和生产边界。
