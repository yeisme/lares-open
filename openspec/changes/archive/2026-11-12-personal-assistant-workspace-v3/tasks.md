# Tasks: personal-assistant-workspace-v3

## 1. 共享原语

- [x] 1.1 [PHASE: FRONTEND] [owner: packages/ui-kit] `workspace.tsx`：WorkspacePage / Panel / SplitPane / SearchField / FilterChip / FilterBar / TreeRow / ContextMenu；Verification：`bun run typecheck`。
- [x] 1.2 [PHASE: FRONTEND] [owner: packages/ui-kit] `timeline.tsx`：TimeAxis / NowLine / Lane / CanvasControls / 网格背景；Verification：`replay.spec`。

## 2. 界面

- [x] 2.1 [PHASE: FRONTEND] [owner: apps/web/app-shell] 单一 Agent 输入坞、活动带并入、会话页隐藏入口、手机一行底部栏；Verification：`shell-hud.spec`。
- [x] 2.3 [PHASE: FRONTEND] [owner: apps/web/pages/library→assets] 资产库：目录树、预览、筛选、排序、多选、右键菜单；Verification：`assets.spec`。
- [x] 2.4 [PHASE: FRONTEND] [owner: apps/web/pages/bots, runs, 关系] 三栏可拖面板、工作情况页签、统一时间线与画布；Verification：`bots.spec`、`replay.spec`。
- [x] 2.5 [PHASE: FRONTEND] [owner: apps/web/pages/quests, system] 换用工作区原语统一美化；Verification：`quests.spec`、`todos.spec`、`connectors.spec`。

## 3. 质量

- [x] 3.1 [PHASE: INTEGRATION] `bun run verify`、浅深色 axe、1440 / 1024 / 390 截图走查、28878 换新版。
