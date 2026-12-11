status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —

# 桌面宿主（desktop/）：Go + MyGo，不是 Tauri

> 证据等级：E2（按 `desktop/` 目录、`go.mod`、`package.json`、`desktop/README.md` 与仓内检索核对）。采集时间 2026-11-24。

本文回答一个反复出现的误读：**Lares 的桌面壳到底是不是 Tauri。答案是否定的。** 当前的 `desktop/` 是 CGO-free 的 Go 宿主（MyGo v0.6.3），Tauri 只存在于早期历史与一份竞品对照文档里。

## 一句话结论

| 问题 | 事实 |
|---|---|
| 还有 Tauri 壳吗 | 没有。仓内没有 `src-tauri/`、`tauri.conf.json`、`Cargo.toml` |
| `desktop/` 是什么 | Go 写的 MyGo 桌面宿主：托管 renderer、跑本机 loopback daemon、做同源代理与 opaque 文件桥 |
| 为什么目录还叫 desktop | 命名是职责（桌面宿主），不是技术栈；改目录名会牵动 `package.json` 脚本、Go module 路径和 CI |
| 为什么还有 `renderer/` 里被追踪的 `index.html` | 给 Go 单测与独立 `go build` 用兜底，不依赖前端构建产物 |

## 目录与职责

```text
desktop/
  main.go  server.go  daemon.go  config.go     宿主进程、loopback 服务、daemon 生命周期、配置
  desktop.go                                   宿主主流程与 WebView 装载
  localbridge.go  port_bridge.go               opaque 文件桥、端口桥
  tray_hotkey.go                               托盘与全局热键
  capsule.go  capsule/                         胶囊浮层（HTML/CSS/JS + 单测）
  renderer/                                    嵌入式 WebView 资产（含被追踪的兜底 index.html）
  build.mjs --prepare                          把 apps/web/dist 铺进 renderer/
  mygo.config.ts                               MyGo 宿主配置
  go.mod  go.sum                               module github.com/yeisme/personal-assistant/desktop（go 1.27.1）
```

## 安全边界（宿主自己守，不交给前端开关）

- **CSP 收紧**：宿主以限制性 CSP 提供 renderer。
- **只同源代理**：仅代理 `/v1/*` 与 `/api/v1/*` 到受管 loopback 控制面，不做通用反向代理。
- **拒绝重定向**：浏览器传输层拒绝重定向，避免被引到第三方。
- **路径不出边界**：本机文件以 opaque `pa-local://file/<id>` 或带鉴权的 loopback URL 暴露，宿主文件系统路径不穿过 WebView 边界。
- **锁屏 fail-closed**：锁屏态下私有文件读取与截屏以 HTTP 423 语义失败，不因为前端传个开关就放行。

## 服务器选择（首次运行）

代理目标是运行时可切的。用户目录下 `server.json` 存 `{"mode":"local"|"remote","origin":"https://…"}`：

- `local` = 受管 loopback daemon（默认 `http://127.0.0.1:4319`）。
- 优先级：`PA_API_ORIGIN` 环境变量最高且会锁定选择（UI 隐藏切换入口）。
- 远程 origin 必须是 `https://` 且不带凭据、路径、query；`http://` 只对 loopback 放行。
- 页面通过 `globalThis.mygo.call("NativeAssistant.<Method>")` 调用，且都过 trusted-page 检查：
  - `GetServerChoice()` → `{configured, mode, origin, locked}`
  - `SetServerChoice(mode, origin)` → 校验 + `GET <origin>/v1/auth/session`（4s 超时、拒绝重定向）探活，成功才落盘切代理；失败以稳定错误码拒绝：`invalid_origin` / `unreachable` / `not_personal_assistant`，另有 `locked` / `forbidden`。
- Web 端在 `configured === false` 时、登录门之前先显示首次运行页；系统 > 设备在未锁定时提供「更换服务器」。**纯浏览器访问看不到这些**：没有 `globalThis.mygo` 就不生效。

## 构建与验证

```sh
# 前端产物铺进 renderer（可用时才执行）
node desktop/build.mjs --prepare

# 宿主与节点单测（CGO 关闭）
(cd desktop && CGO_ENABLED=0 go test -count=1 ./...)
(cd node   && CGO_ENABLED=0 go test -count=1 ./...)

# 只验宿主能否构建
(cd desktop && CGO_ENABLED=0 go build -o ./build/pa-desktop-check . && rm -f ./build/pa-desktop-check)

# 仓根快捷方式
bun run build:desktop
bun run test:go
```

## 历史遗留与命名债（有意保留，不是没换干净）

1. **应用名与用户数据目录保留旧名 `personal-assistant`**：为了老安装能找到自己的数据。README 里已明写。
2. **Go module 路径仍是 `github.com/yeisme/personal-assistant/desktop`**：改路径会让所有导入与私有模块消费一起变，收益低。
3. **`renderer/` 只追踪一个空的 `.gitkeep`**：`//go:embed all:renderer` 要求目录里至少有一个文件，新克隆上没有前端产物也能 `go build` / `go test`（Go 测试用 `fstest.MapFS`，不读嵌入内容）。`index.html` 与其余文件都是 `build.mjs` 从 `apps/web/dist` 复制的产物，带内容哈希，每次前端构建都会变，所以不进版本库；`build.mjs` 清目录时保留 `.gitkeep`。没构建前端时 `build.mjs` 会写一个最小占位 `index.html`。
4. **仓内唯一出现 `tauri` 字样的位置**是 `docs/client/agentes-chat-reference.md` 的竞品对照表（`Web / Expo / Tauri` 那一列描述别人的交付形态），不是本项目技术栈。

## 与前端的边界

- 前端不判断「我在桌面里还是浏览器里」，只探测 `globalThis.mygo` 是否存在。
- 桌面专属能力（服务器切换、本机文件、截屏、锁屏）一律走宿主方法，前端不保留第二套实现。
- 网页端与桌面端共用同一份 `apps/web` 产物，不存在「桌面分支页面」。

## 待确认

- `desktop/capsule/` 的发布范围（是否随桌面安装包一起分发）未在本文核对；需要时以 `desktop/build.mjs` 与打包脚本为准。
