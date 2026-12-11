# 任务清单

## 切片 1：单仓整合与工程基线

- [x] 1.1 将 `agent/personal-assistant` 与 `client/personal-assistant` 合并至 `agent/lares/`（`server/`、`node/`、`packages/`、`apps/`、`desktop/`、`docs/`、`openspec/`），校验 SHA-256 一致性并修正跨目录路径与测试基线。
- [x] 1.2 建立统一 `package.json`、`Taskfile.yml`、`AGENTS.md`、`openspec/config.yaml` 与 `.skills/profiles/targets/agent/lares.txt`，通过 `typecheck`、`lint`、`test:client`、`test:go` 与 `openspec validate --all --strict`。

## 切片 2：`lares-node` 协议扩展

- [x] 2.1 [BACKEND] `node/internal/fsx`：实现安全根目录、目录列举、模糊搜索与只读分片读取（含 symlink 越界防护与敏感路径阻断）。
- [x] 2.2 [BACKEND] `node/internal/gitx`：新增 `Diff` 方法输出变更文件清单与有界 unified patch。
- [x] 2.3 [BACKEND] `node/internal/ports`：跨平台发现本机监听 TCP 端口与进程/工作目录元数据。
- [x] 2.4 [BACKEND] `node/internal/tunnel` & `node/internal/server`：实现 `tunnel.open|data|ack|close` 复用通道、512 KiB 流控与控制帧优先写调度，补充 Go 单元测试并构建静态二进制。

## 切片 3：Hub 控制面端口转发、只读文件与 CLI/MCP

- [x] 3.1 [BACKEND] `server/src/fleet/`：新增 `forwards.ts`、`tunnel` 多路复用管理、`fleet_docs` `forward` 持久化与 `ports`/`fs`/`git.diff` 路由。
- [x] 3.2 [BACKEND] 实现单次票据签发、Mode A Origin 隔离预览监听、Mode B `/proxy/*` 路径反代与 Mode C `/tcp` WebSocket 通道，接入设备锁与审计。
- [x] 3.3 [BACKEND] 扩展 `lares fleet` CLI 与 `lares_fleet_*` MCP 工具，补充集成测试（SSRF、敏感文件、Cookie 隔离、流控与票据）。

## 切片 4：MyGo 桌面端本机端口绑定

- [x] 4.1 [BACKEND] `desktop/port_bridge.go` & `desktop/main.go`：实现 `127.0.0.1` TCP 绑定、`/tcp` WS 桥接、`OpenInLocalIde` 与锁屏/停服清理，并补充 Go 单元测试。

## 切片 5：多栏 Agent Bots 工作区前端与全链路验收

- [x] 5.1 [FRONTEND] `@pa/contracts`、`@pa/client-core`、原 BFF 客户端：新增端口转发、远端文件/Diff 类型、布局偏好、`HttpFleetTransport` 与确定性 `MockFleetTransport`。
- [x] 5.2 [FRONTEND] 实现 `WorkspaceDeck`、`RemoteFilesPane`（含 `⌘P`、引用片段与一键 `vscode://`）、`GitDiffPane`、`PortForwardsPane`、`ServicePreviewPane` 及 `#/bots` / `#/fleet` 联动。
- [x] 5.3 [INTEGRATION] 全量 `typecheck`、`lint`、`vitest`、`test:go`、`build`、Playwright E2E（含 1440/390 明暗 axe）及 `openspec validate --all --strict`，写入脱敏证据包。
