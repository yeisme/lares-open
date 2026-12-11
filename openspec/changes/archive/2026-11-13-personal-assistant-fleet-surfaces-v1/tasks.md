# Tasks
- [x] 1.1 [CONTRACT] fleet 类型与 normalizer
- [x] 1.2 [FRONTEND] fleet-api HTTP + mock
- [x] 1.3 [FRONTEND] 机群页：遥测条、星图、线程列表（机群归在 Bots 下：侧栏不加项，面包屑回 Bots）
- [x] 1.4 [FRONTEND] 机器抽屉、加机器向导、派发对话框、终端（终端按 thread_ref 打开，同 Hub 路由）
- [x] 1.5 [FRONTEND] Bots 侧栏线程视图
- [x] 1.6 [FRONTEND] 单测、e2e、axe、截图
- [x] 1.7 [INTEGRATION] 对接真实 Hub（Vite `/v1` 代理开 ws；dev_owner 下终端 WebSocket 带 `user_ref` 查询参数）
- [x] 1.8 [FRONTEND] F4：调度台「配额快满了」卡片（≥80%、未过重置时间、满的在前，去机群）
- [x] 1.9 [FRONTEND] F5：手机只读机群卡片 `MobileFleetCard`，等你的线程并入 `Needs You`（不可观测的只给对账）

证据：`apps/web/temp/fleet-shots/`（mock 1440/390 × 明暗）、`apps/web/temp/fleet-live/`（真实 Hub：机群页 1440/390 × 明暗 axe 0、无横向溢出，终端流已连接）。
