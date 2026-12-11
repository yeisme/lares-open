# lares-workspace-ports-panes-v1：单仓整合、多模端口转发与 Agent Bots 多栏工作区

## Why

1. 原先 `agent/personal-assistant` 与 `client/personal-assistant` 分立两处维护，联调、OpenSpec、依赖与构建路径分散。已按单仓治理合并入 `agent/lares/`。
2. 现有的 Lares Fleet 仅支持线程列表、PTY 终端与 `git.bundle` 迁移，缺少远端服务端口发现、端口转发预览与本机 TCP 绑定能力；用户在远程开发/运行服务时无法直接在工作台预览 Vite/API/DB 等服务。
3. 用户明确需要以 **Agent Bots 为中心**（而非 VS Code IDE 壳）的工作台体验：保持对话为主，但可以浏览远端真实文件与 Git Diff、管理与预览转发端口、自由组合多栏 Pane（对话、终端、文件、Diff、端口、预览），并支持一键跳转到本地 VS Code / Cursor。

## What Changes

- **单仓合并（`agent/lares/`）**：统一 `server/`、`node/`、`packages/`、`apps/`、`desktop/`、`docs/`、`openspec/` 与 Skill profile，兼容 `lares`/`pa` CLI 与 `LARES_*`/`PA_*` 环境变量。
- **Node 协议扩展（`lares.node.v1`）**：保持零监听端口不变量，新增 `fs.roots`/`fs.list`/`fs.search`/`fs.read`、`git.diff`、`ports.list` 与带流控/优先级调度的 `tunnel.open|data|ack|close` 复用通道。
- **Hub 控制面与双模预览（`server/src/fleet/`）**：新增端口转发持久化（`fleet_docs kind='forward'`）、单次票据签发、Mode A Origin 隔离预览（独立监听端口或泛域名 + 独立预览 Cookie）、Mode B `/proxy/*` 路径反代回退、Mode C `/tcp` WebSocket 通道，以及对应 CLI/MCP 工具。
- **MyGo 桌面端本机绑定（`desktop/`）**：新增 `PortBridge`，在用户桌面 `127.0.0.1:<port>` 绑定真实 TCP 端口经 Hub `/tcp` WS 透传至远端节点，并在锁屏、切服或停用转发时自动释放。
- **多栏 Agent Bots 工作区（`packages/*` + `apps/web/`）**：扩展 `@pa/contracts`、原 BFF 客户端、`@pa/client-core` 与 `#/bots` / `#/fleet` 共享 `WorkspaceDeck`，基于现有 `SplitPane` 与 `CodeView` 提供自由分栏、多终端、`RemoteFilesPane`（含 `⌘P` 与一键 `vscode://`）、`GitDiffPane`、`PortForwardsPane` 与 `ServicePreviewPane`。

## Non-Goals

- 不引入 Monaco、CodeMirror、xterm、TipTap、Yjs、CopilotKit、TanStack、Redux 或 dnd-kit。
- 不做浏览器内重度代码编辑、LSP 补全或调试器；不破坏 `lares-node` 零监听端口安全约束。
- 不创建远程仓库、不执行 `git push` 或生产部署；不运行 `-race` 检测。
