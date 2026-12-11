## 1. CONTRACT 消费（PHASE: FRONTEND）
- [x] 1.1 `@pa/client-core`：bot_genome、live_stage、social_org、group_orchestration、marketplace、genui、canvas_collab、mission、rhythm、taste 解析器的失败闭合测试（未知枚举、密钥剥离、locked 脱敏）（证据：解析器实现在 packages/contracts/src/social-workos.ts，client-core 复用；apps/web/tests/unit/social-workos-contracts.test.ts 覆盖未知枚举回退、恶意蓝图/密钥剥离、locked 脱敏）
- [x] 1.2 `@pa/api-client`：新增 `/v1/social|market|canvas|missions|leases|rhythm|taste|playbooks` 请求封装，注入 `If-Match` 与 `Idempotency-Key`（证据：packages/api-client/src/social-workos-api.ts 覆盖 /v1/social、market、canvas、missions、leases、rhythm、taste、playbooks，注入 If-Match 与 Idempotency-Key）
- [x] 1.3 契约派生 mock 场景：三类空间、六区座位、熔断、恶意蓝图、locked、unknown（证据：packages/api-mocks/src/social-scenario.ts buildSocialMockScenario、packages/api-mocks/src/social-workos-mock.ts；tests/unit/social-workos-core.test.ts、social-workos-frontend.test.tsx 覆盖三类空间、六区、熔断、恶意导入、locked、unknown）

## 2. 基因工坊与舞台
- [x] 2.1 六层基因表单与晋升卡；`If-Match` 冲突处理（证据：apps/web/src/pages/bots/genome/GenomeWorkshop.tsx 六层表单、晋升走 promotionProposalFor、ETag/If-Match）
- [x] 2.2 懒加载 three 转台（复用 `ModelTurntable`），关闭 dispose；GLB 超限回退 SVG（2026-11-12 已实现：GLB_MAX_BYTES=12 MiB，先 fetch 判 Content-Length 与字节数再解析，超限/失败回退 SVG 占位并写明原因，渲染器按 owned 在所有路径 dispose；浏览器级证据：e2e assets.spec.ts A16 用 page.route 喂 12 MiB+1 与 HTTP 500，分别落到 toolarge 与「读取失败：HTTP 500」）
- [x] 2.3 等距 SVG 舞台：六区、strip/split/theater、拖放指派、键盘等价、减少动效降级（证据：packages/ui-kit/src/live-stage.tsx strip/split/theater、拖放与「分配到…」键盘等价、减少动效；tests/unit/social-workos-frontend.test.tsx LiveStage）
- [x] 2.4 `#/stage` 路由；`#/dispatch`、`#/bots` 顶部挂载（证据：apps/web/src/App.tsx stage 路由；DispatchPage 挂 DispatchStage；#/bots 见 pages/bots/genome 与 group）

## 3. 空间与群聊
- [x] 3.1 空间切换器、三类皮肤与面板（OKR 树/损益、冰箱贴/关怀日历、悬赏榜）（证据：apps/web/src/app-shell/SpaceSwitcher.tsx、pages/stage/StagePanels.tsx 含 OKR/损益、冰箱贴/关怀日历、悬赏榜）
- [x] 3.2 仪式 chip（/standup /split /debate /handoff /whisper /hire）、私语栏（证据：pages/bots/group/GroupChatExtras.tsx 六个仪式 chip、WhisperRail.tsx 私语栏）
- [x] 3.3 熔断横幅、裁决卡、自动轮进度、偶遇预算开关、加班申请卡（2026-11-12 完成：stage/SerendipitySwitch（If-Match revision、锁定禁用、unknown 仅对账）与 bots/group/OvertimeRequestCard（budget_exhausted 或额度到顶触发、Idempotency-Key、同键仅在确认未生效后重提）；证据 tests/unit/social-v2-gaps.test.ts、e2e social-v2-gaps.spec.ts S1/O1 与 axe 1440/390 明暗）

## 4. GenUI 与画布
- [x] 4.1 `GenUiRenderer` 八张卡与未知折叠卡（证据：packages/ui-kit/src/genui.tsx；tests/unit/social-workos-ui.test.tsx 八卡与未知折叠卡）
- [x] 4.2 块级 Myers/LCS diff（纯函数）与测试（证据：packages/client-core/src/social-workos.ts diffBlocks/applyHunkDecisions；tests/unit/social-workos-core.test.ts）
- [x] 4.3 画布三视图、`⌘K`、`[ ] A X`、拒绝原因、修订滚动条、sandbox 预览、Tier 2 写回门（证据：pages/office/canvas-collab/CanvasCollab.tsx 三视图、⌘K、] [ A X、拒绝原因、修订滚动条、sandbox="allow-scripts" 预览、Tier 2 写回门；tests/unit/social-workos-ui.test.tsx）

## 5. 任务、市场、节律
- [x] 5.1 `#/quests` 看板/DAG/时间盒与租约条、完成证据表单（2026-11-12 完成：CompletionEvidenceForm 三选一证据+清单确认，后端 409 completion_evidence_required/completion_checklist_required，展示已存证据，不推断 Goal 完成；e2e M1 与 axe）
- [x] 5.2 `#/market` 三标签、导入失败闭合展示、面试抽屉、`#/apps` 重定向（证据：pages/market/MarketPage.tsx 人才/组织包/应用/衣橱标签、ImportDialog.tsx fail-closed、TryoutDrawer.tsx、App.tsx #/apps 重定向到 /market?tab=apps）
- [x] 5.3 晨报/昨日小记/口味中心/提取应用（证据：pages/quests/social/BriefCard.tsx、TasteTab.tsx、MissionsTab.tsx 调 extractPlaybook）
- [x] 5.4 桌面胶囊 360×64（`CGO_ENABLED=0 go test ./...`，`node build.mjs --prepare`）与移动 390（证据：desktop/capsule.go 360×64，2026-11-12 `CGO_ENABLED=0 go test -count=1 ./...` ok；apps/mobile/src/SocialWorkOsMobile.tsx 与 tests/social-workos-mobile.test.tsx。`node build.mjs --prepare` 本次审计只读未重跑）

## 6. Verification
- [x] 6.1 `bun run typecheck && bun run lint && bun run test:unit && bun run build`
- [x] 6.2 Social WorkOS live Axe 与无页面级横向溢出。以 Vite 代理访问 28878，1440/1280/1024/390 四个宽度明暗各一例，共 8/8 最终通过。1280 浅色首跑因 Vite 动态模块加载失败，单例复跑通过。2026-11-12 全量 E2E 为 316 pass / 1 fail（shell-hud S13），本轮只复跑 live spec。证据见 `temp/integration-test-runs/20261119-live-intranet-evidence/`。
- [x] 6.3 `node scripts/check-ui-selectors.mjs` 为 0（证据：2026-11-12 `node scripts/check-ui-selectors.mjs` 为 0）
- [ ] 6.4 `INTEGRATION_PENDING`。已做部分：Vite 4248 → 28878 的 Social WorkOS 11/11、HTTP accept/reject 与 Axe。剩余验收：`PA_LIVE_INTRANET=1 PA_LIVE=1 PA_E2E_PORT=4248 bunx playwright test apps/web/tests/e2e/live-intranet-smoke.spec.ts apps/web/tests/e2e/social-workos-live.spec.ts -g 'A/X|SSE|cursor'`；完成判据：实际 A/X 键盘交互、部署后 SSE cursor replay 与断线续传通过，且 1440/390 明暗无 serious/critical axe。当前保留未勾。
