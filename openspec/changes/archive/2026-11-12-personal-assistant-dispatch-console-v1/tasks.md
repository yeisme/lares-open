# Tasks: personal-assistant-dispatch-console-v1

## 1. 调度台

- [x] 1.1 [PHASE: FRONTEND] [owner: apps/web/pages/dispatch] `dispatch-model.ts`：收件箱、运行中 / 卡住、Bot 负载、待派发、推荐、时间格式。Verification：`tests/unit/dispatch-model.test.ts`。
- [x] 1.2 [PHASE: FRONTEND] [owner: apps/web/pages/dispatch] `DispatchPage.tsx`：计数筛选、就地动作、停止确认、派发、Bot 筛选、拖放落点、模拟时钟锚定快照时间。Verification：e2e `dispatch.spec.ts` D1–D9。
- [x] 1.3 [PHASE: FRONTEND] [owner: apps/web/app-shell] 导航、路由重定向、命令面板与快捷栏入口。Verification：e2e D1、`shell-hud.spec.ts`。

## 2. 删除基地与历史

- [x] 2.1 [PHASE: FRONTEND] [owner: apps/web] 删除 `pages/base`、舞台、工坊、GLB、`game/bus.ts`、世界 token；资产库动作改为「看产出它的回放」。Verification：`bun run typecheck`，UI 门禁。
- [x] 2.2 [PHASE: FRONTEND] [owner: packages/client-core, packages/ui-kit] 删除舞台偏好、类型、`agent-monitor` 舞台模型与办公室图标。Verification：`bun run test:unit`。
- [x] 2.3 [PHASE: DOCS] [owner: client/personal-assistant] 删除基地系列 OpenSpec 变更与 Blender 指南，从 v3 / v7 中移除基地需求；更新 README 与 UI 规格书。Verification：`openspec validate --strict`。

## 3. 验收

- [x] 3.1 [PHASE: VERIFY] `bun run verify` 通过；浅色 / 深色 axe 无 serious 及以上问题；390 宽无横向溢出。
- [x] 3.2 [PHASE: VERIFY] 同源服务重启后打开 `#/dispatch`，并确认 `#/base` 重定向（只读，不做真实写入）。
