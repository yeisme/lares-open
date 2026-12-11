# 任务：Lares Agent 驾驶舱 v1

> 验收命令都在 `agent/lares` 下执行。e2e 使用空闲端口 4290（不用 4238）。不跑 race 检测。证据写入 `temp/integration-test-runs/<run-id>/`。

## 1. 纯核心

- [x] 1.1 `cockpit-events.ts`：事件归一，未知事件丢弃，历史排序并去重。验收：`bunx vitest run tests/unit/cockpit-core.test.ts`（在 `apps/web` 下）
- [x] 1.2 `cockpit-state.ts`：归约、TTL、快照对账（层级跟父节点走、Run 用任务摘要命名）、帧差异。验收：同上
- [x] 1.3 `cockpit-autonomy.ts`：四档，未知档位或 Tier ≥ 2 永远当面审。验收：同上
- [x] 1.4 偏好白名单加入 `cockpitAutonomy` / `cockpitMuted`，并做清洗。验收：`bunx vitest run tests/unit/workbench.test.tsx`

## 2. 数据层

- [x] 2.1 `assistant-event-bus`：live 与 mock 走同一路发布。验收：`bunx vitest run tests/unit/cockpit-ui.test.tsx`
- [x] 2.2 `cockpit-store`：只物化活动线程，按截止时刻调度，页面隐藏时暂停。验收：同上
- [x] 2.3 `cockpit-thread`：线程切片、默认线程、子 Run 补齐。验收：`bunx vitest run tests/unit/cockpit-thread.test.ts`
- [x] 2.4 `cockpit-mock`：live 返回 `unwired`。验收：同上
- [x] 2.5 bff-client `content_studio` 场景与剧本事件、种子审批。验收：`bunx playwright test cockpit`

## 3. 界面

- [x] 3.1 路由、场景归属与 i18n（`nav.cockpit*`）。验收：`bunx vitest run tests/unit/cockpit-thread.test.ts tests/unit/i18n.test.ts`
- [x] 3.2 舰队栏、四种舞台模式、Canvas2D 拓扑与 DOM 覆盖层、环境光
- [x] 3.3 时间轴：逐帧差异与两步回滚
- [x] 3.4 观察者：读记忆库（回退到快照），按 revision 纠正；目标 / 假设 / 风险仅演示模式提供
- [x] 3.5 自主权推杆、中央审批卡、接管栏、沙盒竞技场
- [x] 3.6 微声场 `handoff` / `merge` / `stuck` 与静音开关
- [x] 3.7 入口：会话「更多」菜单与 Run 抽屉的「在驾驶舱打开」

## 4. 验证

- [x] 4.1 单元测试。验收：`bun run --cwd apps/web test:unit`
- [x] 4.2 e2e C1–C12。验收：`PA_E2E_PORT=4290 PA_E2E_OUT_DIR=temp/e2e-cockpit-dist bunx playwright test cockpit`（在 `apps/web` 下，先 `bunx vite build --outDir temp/e2e-cockpit-dist`）
- [x] 4.3 闸门。验收：`bunx tsc -b tsconfig.json`；`node scripts/check-ui-selectors.mjs`；`bunx oxlint`
- [x] 4.4 本 change 自检。验收：`openspec validate lares-agent-cockpit-v1 --strict --no-interactive`
