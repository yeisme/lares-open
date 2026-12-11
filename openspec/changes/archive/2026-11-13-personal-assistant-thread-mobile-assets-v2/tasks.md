# 任务清单

- [x] 1.1 [CONTRACT] 扩展 `packages/contracts` 与 原 BFF 客户端（终端 `history`/`resize`、线程转任务/资产、预设 API、资产标签与 mock）。
- [x] 1.2 [FRONTEND] 重构 `TerminalView.tsx` 与 `ThreadDrawer.tsx`（自适应 `cols×rows`、历史回放、暂停滚屏/搜索复制、指数退避重连、11 键控制栏、多线程切换、内联 `Needs You` 与联动动作）。
- [x] 1.3 [FRONTEND] 升级 `/tasks` 空态引导与 `mock-todos.ts`（区分筛选空 vs 工作区空，支持清空筛选、立即新建、一键导入 Herdr 研发项目预设与从 Herdr 会话生成项目）。
- [x] 1.4 [FRONTEND] 升级 `#/assets` 资产库（按线程/任务筛选、标签/合集编辑、资产↔任务/线程联动）与手机端（`< 820px` 机群/线程入口、只读快照+触控按键、Push 深链）。
- [x] 1.5 [TEST] 补齐 Vitest 单元测、Playwright mock & real-backend E2E（1440 明暗 + 390 手机 + `axe-core`）并通过 `typecheck`/`lint`/`test:unit`/`build`。
