# 任务清单：lares-ecosystem-jobs-v1

> **Owner: `agent/lares`**。这是实施计划，不代表任何任务已经完成；所有验证命令均为待执行命令，任务完成前必须记录真实退出码和脱敏证据。`P`=可并行，`S`=串行，`D`=依赖。所有任务不得执行 `-race`、不得写入凭据/token。

## A. 契约与状态语义

- [x] **1.1 [P][CONTRACTS] 新增 `packages/contracts/src/ecosystem-job.ts`**
  - **范围/owner**：`packages/contracts/src/ecosystem-job.ts`、必要的 `packages/contracts/src/index.ts` 导出；owner=`agent/lares`。
  - **内容**：定义 `assistant.ecosystem_job.v1`、Sonora read 的 kind/delegator、`queued|running|succeeded|failed|unknown` 状态、稳定错误码、`EcosystemJobView`、锁屏投影字段和 `EcosystemJobAllowedActions`。
  - **依赖**：无。可与 2.1、3.1、4.1 并行。
  - **验证命令**：`bun run --cwd packages/contracts typecheck`（若无该脚本则执行 `bunx tsc -p packages/contracts/tsconfig.json --noEmit`）。
  - **预期结果**：类型检查退出码 `0`；导出不引入 secrets 或与 `MediaJobView` 冲突。
  - **失败回查**：核对 `packages/contracts/package.json`、现有 `lares-v4.ts` 的导出约定和 NodeNext 扩展名；确认只新增生态 job 文件，不改媒体契约语义。

- [x] **1.2 [P][CONTRACTS] 实现 `ecosystemJobAllowedActions()` 与 fail-closed normalizer**
  - **范围/owner**：同 1.1；owner=`agent/lares`。
  - **内容**：`unknown` 或 `reconcile_required` 时只返回 `canReconcile: true`、`canResubmit: false`；未知状态/字段安全归一化；拒绝 action kind 的 read-only 入口。
  - **依赖**：1.1。
  - **验证命令**：`bun test packages/contracts/tests ecosystem-job`（按仓库实际测试脚本调整为最小匹配命令）。
  - **预期结果**：契约测试覆盖 unknown、已结算、未知枚举与 action 拒绝，退出码 `0`。
  - **失败回查**：比较 `mediaJobAllowedActions()` 的测试与注释，确认没有把失败态错误开放为 unknown 重试。

## B. 服务端 job 壳与真实 Sonora 执行器

- [x] **2.1 [P][BACKEND] 建立 `EcosystemJobService` 与 owner-scoped record**
  - **范围/owner**：`server/src/ecosystem-jobs/`（或仓库约定的独立 ecosystem job 模块）、相关 service registry；owner=`agent/lares`。
  - **内容**：实现 `submitJob`、`listJobs`、`getJob`、`reconcileJob`、`projectJob`、`emitJobEvent`；只通过 `EcosystemDelegatorHub.delegateSonora(owner, { kind: 'read', params })` 执行，保留 `call_ref`/`artifact_ref`/`receipt_ref`。
  - **依赖**：1.1；与 3.1 HTTP 路由实现可先并行接口 stub，但联调依赖 2.1。
  - **验证命令**：`bun run --cwd server typecheck`；`bun test server/tests/ecosystem-jobs`。
  - **预期结果**：服务端类型检查与聚焦单测退出码 `0`；真实 Sonora adapter 可注入 fake runner，测试不访问外网、不需凭据。
  - **失败回查**：逐项对照 `server/src/media/index.ts` 的 `projectJob`、revision、`emitJobEvent` 与 `server/src/ecosystem/index.ts` 的 `callOf`/unknown 逻辑，确认没有复制 CLI argv 或跨 owner 查询。

- [x] **2.2 [S][BACKEND] 接入幂等、并发去重和 unknown 对账**
  - **范围/owner**：2.1 的 service/store 与 `server/tests/ecosystem-jobs/`；owner=`agent/lares`。
  - **内容**：幂等作用域固定 `${owner}:ecosystem_job:${idempotency_key}`；同 payload replay 不重复执行；不同 payload 返回 `409 idempotency_conflict`；unknown 只可 reconcile，reconcile 只更新本机 call record。
  - **依赖**：2.1；串行于 2.1，供 3.1、4.1、5.1 使用。
  - **验证命令**：`bun test server/tests/ecosystem-jobs/idempotency.test.ts server/tests/ecosystem-jobs/reconcile.test.ts`。
  - **预期结果**：覆盖并发相同键、不同 payload、unknown replay、跨 owner call_ref，退出码 `0` 且断言 CLI runner 调用次数为 `1`。
  - **失败回查**：检查 store 的 `checkIdempotency` digest 是否使用规范化 payload；确认 replay 路径不会调用 `delegateSonora`，并验证未知结果不能被转换为 failed 后重发。

- [x] **2.3 [S][BACKEND] 实现锁屏投影与 SSE 事件命名**
  - **范围/owner**：2.1 service、事件适配层、`server/tests/ecosystem-jobs/privacy.test.ts`；owner=`agent/lares`。
  - **内容**：HTTP 与 SSE 共用 `projectJob`；锁屏清空 params、查询文本、artifact/URI/data，仅返回 `已保护（锁屏）`；事件固定 `ecosystem.job.updated` 并按 owner/job revision 有序。
  - **依赖**：2.1；串行于 2.1，建议在 2.2 后完成。
  - **验证命令**：`bun test server/tests/ecosystem-jobs/privacy.test.ts`。
  - **预期结果**：锁屏响应和 SSE payload 均无 Sonora 参数、标题、URI、token；非锁屏仍保留允许的引用。
  - **失败回查**：对照 media `emitJobEvent` 的 locked 分支，搜索 payload 是否意外带入 raw record 或上游 data；补测锁屏 `GET`、列表和事件三条路径。

## C. HTTP 与 BFF

- [x] **3.1 [P][BACKEND] 增加 ecosystem job HTTP 路由**
  - **范围/owner**：`server/src/http/` 或现有路由挂载点、`server/tests/ecosystem-jobs/routes.test.ts`；owner=`agent/lares`。
  - **内容**：实现 `POST/GET /v1/ecosystem/jobs`、`GET /v1/ecosystem/jobs/:ref`、`POST /v1/ecosystem/jobs/:ref/reconcile`；认证 owner 注入、稳定错误 envelope、Idempotency-Key 必填、`kind:'action'` 拒绝。
  - **依赖**：契约 1.1；可先用 service interface stub，与 2.1 并行，最终联调依赖 2.2。
  - **验证命令**：`bun test server/tests/ecosystem-jobs/routes.test.ts`。
  - **预期结果**：路由状态码和错误码符合 design；跨 owner 统一 `404 not_found`；unknown 无 submit retry 路由。
  - **失败回查**：参照 `server/src/media/index.ts` 的路由注册、`http/responses.ts` 的错误 envelope 和 `office-bridge.ts` 的 owner 解析；禁止复制 media route 到 ecosystem 模块。

- [x] **3.2 [P][BFF] 增加 bff-client transport、SSE 和 normalizer**
  - **范围/owner**：`ecosystem-jobs-api.ts (原 BFF 客户端)`、出口文件及对应 client test；owner=`agent/lares`。
  - **内容**：实现 submit/list/get/reconcile 方法、`ecosystem.job.updated` 事件解析、`EcosystemJobView` fail-closed normalizer；所有 mutation 支持 Idempotency-Key，reconcile 明确不重发。
  - **依赖**：1.1；可与 3.1、4.1 并行。
  - **验证命令**：[当时的验证命令](https://github.com/yeisme/lares/blob/9ecaa10/openspec/changes/archive/2026-11-17-lares-ecosystem-jobs-v1/tasks.md#L63)。
  - **预期结果**：HTTP 400/404/409/423/unknown 响应归一化稳定；不存在“retry”方法或按钮所需 API。
  - **失败回查**：对照 `lares-v4-api.ts (原 BFF 客户端)` 的传输层单例和 media SSE 事件；确认不在 client 持有 canonical state。

## D. 前端入口与可访问性

- [x] **4.1 [P][FRONTEND] 实现 `EcosystemActionDialog` Sonora read UI**
  - **范围/owner**：`apps/web/src/pages/bots/EcosystemActionDialog.tsx`（按实际目录调整）、相关 i18n/token；owner=`agent/lares`。
  - **内容**：仅展示 Sonora read 表单；按 `ecosystem_readiness.sonora` fail-closed 门禁；提交后展示 job 状态与 SSE 更新；unknown 只显示「对账核实（不重发）」；锁屏显示保护/解锁提示，不显示敏感参数。
  - **依赖**：1.1、3.2；与 2.1 可并行开发 UI mock，但接线依赖 3.2。
  - **验证命令**：`bun run --cwd apps/web typecheck`（若无脚本则使用根 `bun run typecheck` 的客户端 gate）。
  - **预期结果**：TS/JSX 检查退出码 `0`；中英文 locale 完整；无裸 CSS selector、硬编码 hex、重试按钮。
  - **失败回查**：参照 `AdaptivePaneDeck.tsx` 的 readiness 消费和 `apps/web/src/lib/lares-v4.ts` transport 单例；检查无 Provider 时是否 fail-closed。

- [x] **4.2 [S][FRONTEND] 挂载入口、状态动作和锁屏投影**
  - **范围/owner**：`apps/web/src/pages/bots/AdaptivePaneDeck.tsx`、Bot workspace route 与组件测试；owner=`agent/lares`。
  - **内容**：只在 Sonora readiness 可用时渲染入口；将 job view/projected events 接入 dialog；`ecosystemJobAllowedActions()` 驱动动作，不从 status 自行推断；保留 390px 可用布局。
  - **依赖**：4.1、3.2；串行于 4.1。
  - **验证命令**：`bun test apps/web/tests/unit/ecosystem-action-dialog.test.tsx`。
  - **预期结果**：覆盖 readiness 缺失/未知时不渲染、unknown 无重试、锁屏字段脱敏、SSE 状态更新。
  - **失败回查**：核对 `useReachCapabilities`/现有 ecosystem readiness 约定，避免为测试添加默认全开能力；按既有组件 standalone 测试传入显式 capability override。

## E. 回归测试与端到端

- [x] **5.1 [P][TESTS] 契约与服务端单测矩阵**
  - **范围/owner**：`packages/contracts/tests/`、`server/tests/ecosystem-jobs/`；owner=`agent/lares`。
  - **内容**：覆盖状态机、action policy、unknown 只对账、锁屏不外发/不泄露、跨 owner 不可见、相同幂等键不重复执行、digest 冲突、SSE 命名与 revision。
  - **依赖**：1.2、2.2、2.3；可并行拆成契约和服务端两组。
  - **验证命令**：`bun test packages/contracts/tests/ecosystem-job.test.ts server/tests/ecosystem-jobs`。
  - **预期结果**：聚焦测试退出码 `0`；fake Sonora runner 只在预期 submit 次数执行。
  - **失败回查**：按失败类别回查契约 normalizer、service projector、owner key 和 `callOf`；禁止通过放宽断言掩盖 unknown 重发。

- [x] **5.2 [P][E2E] Playwright Sonora job flow（axe + 390px）**
  - **范围/owner**：`apps/web/tests/e2e/ecosystem-jobs.spec.ts`、验证矩阵配置；owner=`agent/lares`。
  - **内容**：覆盖 readiness 可用入口、提交到 succeeded、unknown 只显示对账、跨 owner 不可见、锁屏脱敏；每个关键页面执行 axe serious/critical 检查，并在 `390x844` 断言无横向溢出。
  - **依赖**：3.1、4.2、5.1；可与 5.3 编写计划并行，执行依赖全链路集成。
  - **验证命令**：`bun run --cwd apps/web test:e2e -- ecosystem-jobs.spec.ts`（或仓库实际 Playwright project 命令）。
  - **预期结果**：Playwright 用例通过；axe 无 serious/critical；390px `scrollWidth <= clientWidth`。
  - **失败回查**：先查看服务端 fixture 与 readiness seed，再定位是投影、路由还是布局；不得跳过 axe、不得把 viewport 断言改宽。

- [x] **5.3 [P][TESTS] 旧媒体/生态回归与 conformance**
  - **范围/owner**：既有 ecosystem delegator、media job 和 readiness conformance 测试；owner=`agent/lares`。
  - **内容**：确认新增 job 不改变 `assistant.ecosystem_delegation.v1`、`mediaJobAllowedActions()`、`ECOSYSTEM_*` 映射和 `buildAmbientHud` fail-closed 行为。
  - **依赖**：2.1、4.2；可与 5.2 并行。
  - **验证命令**：`bun test server/tests/ecosystem-delegators.test.ts server/tests/media packages/contracts/tests`。
  - **预期结果**：既有回归测试退出码 `0`，无源码/测试行为回退。
  - **失败回查**：只修本变更涉及的契约、服务或路由；若必须修改既有模块边界，先回到 design 评估，不在本任务偷偷扩大范围。

## F. 集成证据

- [x] **6.1 [S][VERIFY] 执行 `bun run verify` 并生成脱敏证据包**
  - **范围/owner**：根脚本 `bun run verify`、`scripts/run-verification.mjs` 的既有 evidence 输出；owner=`agent/lares`。
  - **内容**：在所有实现和聚焦测试完成后执行完整验证，确认 typecheck、lint、server/client tests、build、e2e-axe-matrix、openspec-all 等 gate 覆盖本变更；不运行任何 `-race`。
  - **依赖**：5.1、5.2、5.3；必须串行作为最终门禁。
  - **验证命令**：`bun run verify`。
  - **预期结果**：命令真实退出码 `0`；证据包包含脱敏 `summary.json`、`command.txt`、`stdout.log`、`stderr.log`、`env.json`、`artifacts/`，且无 token、cookie、prompt 或完整业务参数。
  - **失败回查**：读取失败 gate 的 `summary.json` 与对应 stdout/stderr，按 gate 单独重跑；若为 OpenSpec 校验，先执行 `openspec validate lares-ecosystem-jobs-v1 --strict --no-interactive` 并修正文档；不得删除失败证据或声称通过。

## 实施记录（2026-11-17）

实际测试文件与计划路径不同，以下为真实执行的命令与结果（均无外网、无凭据、无 `-race`）：

- 1.1 / 4.1：`bun run typecheck`（server + `tsc -b` + UI selector gate）退出码 `0`；`bun run lint` 0 error，`0 naked selectors, 0 hardcoded hex colors`。
- 1.2 / 3.2 / 5.1：[当时的验证命令](https://github.com/yeisme/lares/blob/9ecaa10/openspec/changes/archive/2026-11-17-lares-ecosystem-jobs-v1/tasks.md#L126) → 14 pass / 0 fail。新增 `原 BFF 客户端tests/ecosystem-jobs-api.test.ts`（fake fetch：400/404/409/423 稳定错误码、网络不可达、unknown 只走 `/reconcile` 且无 retry/resubmit 方法、SSE 只投递 `ecosystem.job.updated`、mock 仅 `?mode=mock`）。
- 2.1–2.3 / 3.1 / 5.1 / 5.3：[当时的验证命令](https://github.com/yeisme/lares/blob/9ecaa10/openspec/changes/archive/2026-11-17-lares-ecosystem-jobs-v1/tasks.md#L127) → 65 pass / 0 fail（覆盖幂等 replay/冲突/并发去重、unknown 对账、跨 owner 404、锁屏投影、SSE 命名/revision/cursor）。
- 4.2：`bunx vitest run tests/unit/ecosystem-action-dialog.test.tsx`（apps/web）→ 7 pass（双门禁 fail-closed、unknown 仅「对账核实（不重发）」且不调用 submit、锁屏脱敏、提交 + 订阅更新、旧 revision 不回滚）。
- 5.2：`PA_E2E_PORT=4290 CI=1 bunx playwright test ecosystem-jobs.spec.ts` → 4 passed（axe serious/critical、390px 无横向溢出、unknown 仅对账、锁屏脱敏）；跨 owner 不可见由 5.1 路由测试覆盖。
- 6.1：`bun run verify` 退出码 `0`，全部 9 个 gate 通过（server 837 pass、web 827 + mobile 26 + dsh-plugin 15、e2e-axe-matrix 43 passed（端口 4538）、openspec 115 项、skills profile）；证据包 `temp/integration-test-runs/2026-11-17T06-39-10-103Z-e66318e6/`，密钥模式扫描为空。
