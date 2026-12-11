## ADDED Requirements

### Requirement: `apps/web/src/App.tsx` SHALL 裁剪 20 条已退场重定向并仅保留 `ADR 0009` 规定的 7 条高价值兼容重定向

遵循 `ADR 0009`，`apps/web/src/App.tsx` MUST 移除 `base`、`work`、`quests`、`tasks`、`routines`、`approvals`、`goals`、`stage`、`market`、`apps`、`templates`、`cockpit`、`cockpit/:thread`、`runs`、`machines`、`media`、`archive`、`audit`、`commerce`、`safety` 共 20 条旧重定向，仅保留 `index`/`*` 与 7 条高价值外部书签重定向。

#### Scenario: 访问保留与移除路由的终态行为
- **WHEN** 客户端分别导航至保留书签（`#/workbench`、`#/dispatch`、`#/today`、`#/automation`、`#/runs/run_123`、`#/library`、`#/settings`）与已移除路由（`#/quests`、`#/market`、`#/cockpit`）
- **THEN** 保留书签 SHALL 准确落入对应 `5+1` 目标页并透传 `run_123` 等查询参数，而已移除路由 SHALL 由通配 `*` 兜底重定向至 `/inbox`

### Requirement: 终态 E2E 路由/性能锚点、`CGO_ENABLED=0` 静态构建与全仓验证 SHALL 全部通过并落盘脱敏证据

Wave 18 MUST 将受影响的 E2E 测试（`contrast-axe`、`viewport-matrix`、`four-state`、`reduced-motion`、`workbench-perf`、`lares-daily-v4`、`bots-v4-contract`）重锚定至现行 `5+1` 路径并保持 `P95_BUDGET_MS = 20`，同时通过 `check-docs.mjs`、`check-ui-selectors.mjs`、`CGO_ENABLED=0` Go 构建/测试（禁用 `-race`）与 `bun run verify` 产出 `"status": "passed"` 证据。

#### Scenario: 重新锚定后的性能与可访问性 E2E 门禁
- **WHEN** 运行 `bun run verify` 执行 `e2e-axe-matrix` 与 `workbench-perf.spec.ts`
- **THEN** 8 路 × 2000 事件舞台的 240 帧采样 p95 帧时 SHALL 小于 `20ms`，全部视口（1440×900、768×1024、390×844）与暗/亮主题对比度 Axe 校验 SHALL 零违例通过，且 `summary.json` 状态为 `"passed"`

#### Scenario: 终态 Go 静态构建与单仓提交合规
- **WHEN** 在 `node/` 与 `desktop/` 执行 `CGO_ENABLED=0 go test -count=1 ./...`、`go vet ./...` 以及根目录 `bun run build && bun run build:desktop`
- **THEN** 所有二进制构建与测试 SHALL 均以零错误退出，未使用 `-race` 参数，且工作区无任何构建产物被暂存至 Git
