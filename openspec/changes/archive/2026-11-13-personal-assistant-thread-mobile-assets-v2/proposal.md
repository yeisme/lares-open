# personal-assistant-thread-mobile-assets-v2：Web 终端富交互、任务空态预设、资产闭环与手机端补全

## 背景与问题
1. `TerminalView` 仅有基础文本发送与 5 个按键，缺少历史回放查看、暂停滚屏、搜索复制、WS 指数退避重连、PTY 尺寸同步与 `Tab / Shift+Tab / Ctrl-D / Ctrl-L / ← / →`。
2. `ThreadDrawer` 缺少多线程快速切换、内联 `Needs You` 审批卡以及转任务/存资产入口。
3. `/tasks` 在空筛选或空库时只展示静态文字 `没有符合条件的任务 / 换个清单或筛选，或在上面添加一条。`，缺乏一键清空筛选、新建或导入 Herdr/Demo 预设入口；手机端（`< 820px`）缺少直接的机群与线程只读快照入口，资产库缺少按线程/任务筛选与标签管理。

## 范围
- **Contracts & BFF Client**：扩展 `TerminalSession`（`resize`、`onHistory`、`onState`）、`presets` / `toTodo` / `captureArtifact` / `fromHerdr` / `patchArtifact` API 与 mock 对应实现。
- **Web Fleet / Terminal**：重构 `TerminalView.tsx` 与 `ThreadDrawer.tsx`。
- **Web Tasks & Empty State**：升级 `TaskViewHost.tsx`、`TableView.tsx`、`TasksPage.tsx` 空态交互与 `mock-todos.ts` Herdr 项目数据。
- **Web Assets & Mobile**：升级 `AssetsBrowser.tsx` / `AssetPreview.tsx`、`AppShell.tsx` / `mobile-tabs.ts` 与 `apps/mobile` 伴侣组件及 Push 深链。
