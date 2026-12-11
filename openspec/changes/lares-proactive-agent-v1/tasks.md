# 任务：Lares 主动 Agent v1

状态以已提交代码、现有测试断言及可复跑证据为准。命令从 Lares 根目录执行。待补的验收用例保留未勾。

## Step 0 投影适配

- [x] 核对原始投影及缺失字段，完成只读适配。提交 `e83478b`，见 `docs/architecture/proactive-field-map.md`、`server/src/proactive/projection-adapter.ts` 及同目录测试 `maps all six real server states without inventing a state`、`preserves unknown raw state and degrades it to error`。

## Step 1 共享合同

- [x] 提供意图、风险、检查点、触发器与结果的类型及 Zod 解析。提交 `5f16ad7`，见 `packages/contracts/src/proactive/`。 `contracts.test.ts` 的 `rejects empty goal, success criteria, and out-of-scope with paths`、`rejects each missing trigger governance block` 和 `rejects verified claims without evidence and assumptions under verified status` 覆盖主要校验。

## Step 2 风险门禁

- [x] 完成四维计分、阈值、七类硬停覆盖、缺失动作默认及澄清拦截。提交 `eb9c6dc`，见 `server/src/proactive/risk-evaluator.ts` 及同目录测试 `holds exact decision boundaries at 15/16, 39/40, and 69/70`、`forces hard_pause for all seven Hard-Stop reasons even at score zero`、`matches the six plan examples`。
- [x] 将解析和真实风险快照接入意图创建及执行器副作用前的拦截。（✅ 2026-11-28 Wave A–D 证据：后端 B2 接入风险快照与外写前门禁拦截，缺失声明拒绝外写授权、软停与硬停零副作用、低风险倒计时仅在适用条件启动；单测与真后端 E2E `apps/web/tests/e2e/proactive-live.spec.ts` 4/4 PASS。）

## Step 3 契约、检查点和续接

- [x] 工作流存储合同版本和检查点处置，按原键回放，返回原断点令牌。配置 PGlite 存储可恢复挂起记录。提交 `fa8c120`，见 `server/src/proactive/workflow-engine.ts`、`store.ts` 及 `workflow-engine.test.ts` 的 `contract CAS, lifecycle resolution, and hard-stop skip rejection`、`all seven checkpoint kinds enforce allowed actions and return continuation token`、`resolutionId is idempotent and replays the original result`、`open contracts and checkpoints survive a PGlite restart`。
- [x] 把澄清回答、范围更新、仅观察和七种处置接到原执行帧。（✅ 2026-11-28 Wave A–D 证据：后端 B2 持久化澄清回答与范围更新，七种处置接入原执行帧续接/停止分支，验证 `reject`/`defer` 停止后续、同键幂等与迟到回调不重启已停分支；真后端 `proactive-live.spec.ts` 4/4 PASS。）

## Step 4 触发评估

- [x] 四类登记与八组 schema 校验，评估时应用去重、跨午夜静默、封顶、失败退避与硬停分支。提交 `35cd1ea`，见 `server/src/proactive/trigger-scheduler.ts` 及同目录测试 `dedupe window records the second evaluation as deduped without a second run`、`drop, queue_until_end, and urgent_hard_stop_only handle cross-midnight quiet windows`、`maxRuns exhausts the trigger and failure retry enters exponential backoff`。
- [x] 接入真实触发来源、条件求值、静默队列补跑、终止和通知，确保试跑无运行副作用。（✅ 2026-11-28 Wave A–D 证据：后端 B2 接入四类真实信号评估、静默队列补跑与去重，验证软硬停不派发且 `dryRun: true` 零运行副作用与不污染正式去重表。）

## Step 5 结果服务与 HTTP/SSE

- [x] 结果服务校验七段、保存不可撤销原因、回放报告并记录回滚审计。提交 `63a1342`，见 `server/src/proactive/outcome-service.ts` 及同目录测试 `stores a complete report with explicit not-done and non-rollback reason`、`same resolutionId replays one report without a second event`、`rollback requires an executable snapshot or explicitly reports unavailable`。
- [x] 挂载按请求 owner 分域的路由与 SSE，验证 A 可查自己的报告，B 得到 404 或空快照，事件重放不串 owner。提交 `2feea77`，见 `server/src/http/server.ts`、`server/src/proactive/http-routes.ts` 及同目录测试 `reports are owner-scoped and report resolution is idempotent`、`proactive SSE replay is delivered only to the same owner`。
- [x] 将 HTTP store 接到持久化，回滚调用实际快照恢复，补齐写入错误与游标恢复测试。（✅ 2026-11-28 Wave A–D 证据：后端 B2 完成持久化回滚描述符与重启后真实快照恢复、幂等审计、`423 device_locked` 锁屏拦截、SSE 首帧冲刷及写入错误/游标恢复测试；`server/src/proactive/` 与真后端 E2E 通过。）

## Step 6 前端状态和投影合并

- [x] 快照 API、store、最高风险选择器、子签及并发提交去重。提交 `d42a44f`，见 `apps/web/src/features/proactive/` 与 `apps/web/tests/unit/proactive-store.test.ts` 的 `sorts the top blocking item by risk score`、`maps checkpoint and intent contract to second-layer station badges`、`prevents duplicate resolution while retaining the resolution id`。离线测试只断言连接状态。
- [x] 将后端快照数组映射为前端索引，接通 SSE 游标，断网时保留快照、禁写并允许人工使用原键重试。（✅ 2026-11-28 Wave B–D 证据：前端 S1/S2 完成真实快照数组索引映射、SSE 首帧冲刷与游标重连、游标过期刷新、未知检查点降级、断网保留快照禁写与原键人工重试；单测与 `proactive-live.spec.ts` 4/4 PASS。）

## Step 7 园区子签

- [x] 园区已接入检查点和待确认契约子签。提交 `60c4b25`，见 `apps/web/src/pages/workbench/village/` 与 `apps/web/tests/e2e/proactive-hud.spec.ts` 的 `阻塞站点显示检查点子签并可点击`、`390 2D 降级保留状态与徽章`、`reduced motion disables village animation`。
- [x] 补报告印记、WebGL 不可用或丢失后的等价信息及多站点布局验收。（✅ 2026-11-28 Wave B–D 证据：前端 S1/S2 补齐报告印记、WebGL 不可用/丢失 2D 等价降级及 1440×900 / 768×1024 多站点布局验收；真后端 `proactive-live.spec.ts` 4/4 PASS。）

## Step 8 介入 HUD 与意图卡

- [x] Workbench 已挂载介入 HUD 和意图卡，风险计、澄清与范围操作有组件入口。提交 `7c55c9f`，见 `apps/web/src/pages/workbench/index.tsx`、`apps/web/src/features/proactive/components/IntentContractCard.tsx` 及 `proactive-agent-flow.spec.ts` 的园区 HUD 冒烟断言。
- [x] 验收完整风险输入、低风险倒计时与 Esc 截停、澄清回答持久化和范围更新。（✅ 2026-11-28 Wave B–D 证据：前端 S1/S2 补齐意图卡组件用例及 HUD 打开提交浏览器断言，覆盖低风险倒计时、Esc 截停、澄清持久化与范围更新；真后端 `proactive-live.spec.ts` 4/4 PASS。）

## Step 9 七类面板与处置

- [x] 七类面板路由及七种处置按钮已登记。 `PromptInjectionView.tsx` 使用 React 文本子节点， `CheckpointPanel.tsx` 隐藏注入类的批准按钮。提交 `616464c`，后端拦截证据为 `fa8c120` 的 `all seven checkpoint kinds enforce allowed actions and return continuation token`。
- [x] 补各类证据形态、未知类型安全降级、scopePatch/note 端到端传递和失败重试。（✅ 2026-11-28 Wave B–D 证据：前端 S1/S2 + 后端 B2 验证七类证据/未知降级、`scopePatch`/`note` 端到端传递、注入面板原文可见/零生成链接/无批准入口且后端硬拒绝；真后端 `proactive-live.spec.ts` 4/4 PASS。）

## Step 10 结果报告视图

- [x] 七段报告展示、验证展开与回滚确认组件已登记。提交 `6f1fb64`，见 `apps/web/src/features/proactive/components/OutcomeReportPanel.tsx`。现有验证为 Web 构建和主动 Agent 浏览器冒烟，报告语义由 Step 5 服务测试覆盖。
- [x] 验收实际报告挂载、假设与未验证展示、回滚确认和人工待决操作。（✅ 2026-11-28 Wave B–D 证据：真后端响应断言七段报告、假设/未验证展示、不可回滚原因、二次确认前零写入及同键幂等回滚；`proactive-live.spec.ts` 4/4 PASS。）

## Step 11 触发器配置和端到端

- [x] 已有触发器列表、模板、配置面板和试跑入口。提交 `a00d754`，见 `apps/web/src/features/proactive/components/TriggersWorkbench.tsx`、`TriggerEditorDrawer.tsx`。 `proactive-agent-flow.spec.ts` 覆盖园区 HUD、390 宽度和减少动效的冒烟。
- [x] 统一浏览器与服务端的 `user_behavior` 类别及去重模板格式，接入真实站点和八项校验反馈。（✅ 2026-11-28 Wave B–D 证据：前后端统一 `user_behavior` 类别与去重模板，补齐八项字段校验、四类保存、暂停与 `dryRun: true` 无意外运行验收。）
- [x] 完成触发器创建、风险门禁、意图确认、检查点续接、结果报告与断网的真后端浏览器联调。（✅ 2026-11-28 Wave C/D 证据：真后端 Chrome E2E `apps/web/tests/e2e/proactive-live.spec.ts` 4/4 PASS，覆盖 1440×900、768×1024 与 reduced-motion，脱敏证据落盘 `temp/integration-test-runs/wave-c-2026-11-28T11-17-09-583Z-11408a4a/`。）

## 规格收口

- [ ] 取得 `docs/herdr/PROACTIVE-AGENT-PROTOCOL.md` 原文并做字段、事件顺序、owner 权限与续接凭据逐项对照。依赖 Herdr 侧协议原文。

本轮复跑 `bun test packages/contracts/src/proactive/contracts.test.ts server/src/proactive/` 输出 `49 pass`、`0 fail`。 `bun run --cwd apps/web test:unit tests/unit/proactive-store.test.ts` 输出 `Tests  4 passed (4)`。临时目录构建通过，随后使用 `PA_E2E_OUT_DIR` 指向该构建执行 `bun run --cwd apps/web test:e2e tests/e2e/proactive-hud.spec.ts tests/e2e/proactive-agent-flow.spec.ts`，输出 `7 passed (6.2s)`。
