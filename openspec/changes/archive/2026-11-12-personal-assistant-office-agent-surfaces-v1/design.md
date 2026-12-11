# 设计：契约扩展、Alma 级办公工作台、MyGo 原生桌面端、移动端配对与 DSH 桥接插件

## 1. 客户端多端架构图

```mermaid
flowchart LR
    subgraph Shared [packages/* 共享核心]
      Contracts[@pa/contracts<br/>Fail-Closed Parsers]
      Core[@pa/client-core<br/>Snapshot + SSE + E2EE Pairing Client]
      BFF[original BFF client<br/>Live Fetch/SSE + Mock Scenarios]
      UIKit[@pa/ui-kit<br/>Tailwind v4 @theme + Radix + Canvas/Voice/PluginFrame]
    end

    subgraph Hosts [多平台产品表面]
      Web[apps/web · Alma 级办公工作台<br/>Needs You / Herdr Flip / Office Canvas / Prompt Apps / Memory]
      Desktop[desktop/ · MyGo v0.6.3 Go Host<br/>CGO_ENABLED=0 · Tray / Hotkey / Capture / pa-local:// / Lock Watch]
      Mobile[apps/mobile · 手机配对伴侣端<br/>QR Pairing · LAN / E2EE WS · Tap-to-Answer & Approve]
      DSH[packages/dsh-plugin · @yeisme/dsh-personal-assistant<br/>sidebar.panellist + main + right Companion + /api/pa-bridge/rpc]
    end

    Contracts --> Core
    BFF --> Core
    Core --> Web
    UIKit --> Web
    Web -->|embedded dist| Desktop
    Core --> Mobile
    UIKit --> Mobile
    Contracts --> DSH
    BFF --> DSH
```

## 2. 核心交互与安全边界

1. **分屏 Office Canvas 与插件隔离帧**：
   - 交互式 HTML/React/SVG 成果与第三方插件自定义面板一律运行在 `sandbox="allow-scripts"`（不含 `allow-same-origin`）且带严格内联 CSP 的隔离 `iframe` 中，仅通过结构化 `postMessage` 协议接收只读数据投影或发起需宿主确认的意图请求。
2. **MyGo 桌面宿主（`desktop/`）安全桥**：
   - 校验 `mygo.CallerPage(ctx) == mygo.CallerWindow(ctx).Page()` 且来源属于受信任本机 origin，拒绝一切跨站导航和未授权权限请求。
   - 本机文件与截屏一律映射为不透明 `pa-local://<id>` 引用并经受限 loopback 媒体/文件服务按 Range 读取，绝不向页面暴露宿主绝对路径。
   - 监听 macOS/Windows/Linux 锁屏与睡眠事件，锁屏瞬间同步 `device_locked = true`，界面自动遮蔽 `private` 级记忆、消息与成果摘要。
3. **移动端 E2EE 配对（`apps/mobile`）**：
   - 扫码获取一次性短效配对码与桌面公钥指纹，通过 X25519 协商会话密钥并以 AES-256-GCM 封装转发负载；网络中断或序号跳变一律回退重新拉取加密快照。
4. **DSH 插件桥（`packages/dsh-plugin`）**：
   - 不使用对第三方禁用的 `ctx.connection.rpc.handle`，统一使用 `ctx.connection.fetch.register({ path: '/api/pa-bridge/rpc', methods: ['POST'], requestBody: 'buffered', fetch })` 并包裹 `try/catch` 返回标准 `{ ok, data, error }` JSON。
