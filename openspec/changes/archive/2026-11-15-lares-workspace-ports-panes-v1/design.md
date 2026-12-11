# 设计方案：Lares 单仓整合、端口转发与多栏工作区

## 1. 总体数据流与隔离边界

```mermaid
flowchart LR
  Web["Web / Desktop WebView (#/bots & #/fleet)"] -->|HTTP + SSE + Terminal WS| Hub["Lares Hub (server/)"]
  Web -->|Mode A: 独立 Origin + preview Cookie| Prev["Hub Origin-Isolated Preview"]
  Web -->|Mode B: /v1/fleet/forwards/:ref/proxy/*| Hub
  Desktop["MyGo Desktop PortBridge (127.0.0.1:localPort)"] -->|Mode C: POST /ticket + WS /tcp| Hub
  Hub -->|lares.node.v1 stdio NDJSON (优先级队列 + 512KiB 窗口)| Node["lares-node (Go, 零监听端口)"]
  Node -->|fs.* / git.diff| FS["远端 cwd / worktree 只读文件与 Diff"]
  Node -->|ports.list| Proc["本机 TCP 监听端口探测"]
  Node -->|tunnel.open/data/ack/close (仅回环允许)| Target["远端 127.0.0.1:<remotePort>"]
```

## 2. 安全边界

1. **Origin 隔离预览**：被代理的远端 Vite/Web 服务可能运行未受信任代码。Mode A 使用独立端口（或 `<fwd_ref>.<LARES_PREVIEW_DOMAIN>`）作为独立浏览器 Origin，用一次性 `ftk_fwd_*` 票据换取仅限该预览 Origin 的 `lares_preview_auth` HttpOnly Cookie，彻底隔离 Hub 主站 `pa_session` 与 `localStorage`。Mode B 路径代理剥离 Hub `pa_session`/`authorization` 请求头。
2. **节点只读文件防越界与脱敏**：`fs.*` 强制 `EvalSymlinks` 校验确保不逃逸出授权 `root`；默认阻断 `.ssh/`、`.gnupg/`、`*.pem`、`*.key`、`id_rsa*`、`id_ed25519*`、`.env*`、`.git/objects`，返回稳定错误码 `sensitive_blocked`。
3. **隧道目标限制与优先调度**：`tunnel.open` 仅允许 `127.0.0.1`、`::1`、`localhost`（或 `LARES_NODE_TUNNEL_ALLOW_HOSTS` 显式放行列表）；`lares-node` 写队列优先发送 RPC 响应、`sample`、`agent.status` 与 `terminal.frame`，避免大文件下载饿死终端交互。
4. **桌面端口绑定清理**：`PortBridge` 仅绑定 `127.0.0.1`，在设备锁屏、切服（`SetServerChoice`）、收到 `forward.updated(stopped)`/`forward.removed` 或进程退出时立即关闭监听。

## 3. 多栏 Agent Bots 工作区布局

- 基于 `@pa/ui-kit` 既有 `SplitPane`（`direction="row" | "column"`）构建 `WorkspaceDeck`，支持预设切换（纯对话 / 左右分栏 / 上下分屏 / 三栏）及 `[` / `]` 折叠，布局偏好保存在 `SafeUiPreferences`（无敏感数据）。
- `WorkspaceDeck` 统一承载内置工作区 Pane（`terminal`、`files`、`diff`、`ports`、`service_preview`）以及 Agent 通过 `pane.set` 推送的面板（`agent_markdown`、`agent_table`、`agent_chart`、`agent_webapp`、`remote_file`、`git_diff`、`port_preview`）。
