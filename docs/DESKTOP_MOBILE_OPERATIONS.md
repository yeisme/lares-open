status: draft
owner: agent/lares
updated: 2026-12-01
openspec: —

# 桌面端打包与 390px 移动端验收手册

本文记录 MyGo 桌面宿主与 `lares-node` 的打包产物、本地 Hub 自愈 / 诊断流程，以及 `390×844` 移动端验收清单。

## 1. 打包与产物

| 命令 | 产物 | 说明 |
| --- | --- | --- |
| `bun run build:node` | `node/dist/lares-node-{linux,darwin}-{amd64,arm64}`、`lares-node-windows-amd64.exe` | `CGO_ENABLED=0` 静态二进制，stdio NDJSON，零监听端口 |
| `bun run build:desktop` | `desktop/build/pa-desktop`（已被 `.gitignore` 忽略） | MyGo v0.6.3 宿主；`--prepare` 把 `apps/web/dist` 暂存到内嵌 `desktop/renderer/` |
| `cd desktop && go test ./...` | — | 桌面宿主单测；**禁止 `-race`** |

建议顺序：`bun run build:web` → `bun run build:node` → `bun run build:desktop` → `cd desktop && go test ./...`。

## 2. 本地 Hub 自愈与诊断

1. 桌面宿主托管本地 PGlite 守护进程（默认回环 `http://127.0.0.1:4319`）；`PA_API_ORIGIN` 环境变量优先并锁定服务器选择。
2. 界面空白或 `/v1/*` 报错：先看 System → 设备，确认服务器选择（本地 / 远程）；远程地址必须 `https://`（回环可 `http://`）。
3. 远程探测失败的稳定错误码：`invalid_origin`、`unreachable`、`not_personal_assistant`（另有 `locked`、`forbidden`）。
4. 守护进程异常：退出宿主后重开，宿主会重新拉起守护进程；仍失败时用 `lares` CLI 的 `--json` / `--explain` 输出定位，再对账状态（状态未知只对账，不盲目重试）。
5. 锁屏时私有文件读取与截屏以 HTTP 423 fail-closed，属预期行为。
6. 排障证据写入 `temp/integration-test-runs/<run-id>/`，自动脱敏。

## 3. 390×844 移动端验收清单

- [ ] `/agents` 任务分发台、团队蜂群视图、首次配置向导、计划卡：`scrollWidth <= clientWidth`，无横向滚动条。
- [ ] 上述界面内的按钮触控热区高度 `>= 44px`（容器统一用 `max-md:min-h-11`）。
- [ ] 向导弹窗不超出视口，步骤标签可切换。
- [ ] `FreeformPaneEngine` 在 `<768px` 降级为单窗格 Tab 切换（无分屏、无分隔条、无浮窗）。
- [ ] `node scripts/check-ui-selectors.mjs` 通过：无裸 CSS 选择器、无硬编码 hex、无 `transition-all` / `animate-ping`。
- [ ] 自动化：`cd apps/web && bunx playwright test mobile-390-upgrade` 与 `bunx vitest run tests/unit/freeform-pane-engine-narrow`。

> `BotsPage` 在 `<820px` 走自己的窄屏列表 / 详情布局，不挂载分屏引擎，因此引擎的窄屏降级由单测覆盖。
