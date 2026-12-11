# lares-node

Lares Fleet 的每机守护进程（Go，纯标准库，`CGO_ENABLED=0`）。通过 stdin/stdout 说 `lares.node.v1`（NDJSON），**不监听任何端口**；日志只写 stderr。协议见 `../docs/fleet/contract.md` 第 1 节。

## 用法

```bash
lares-node serve --stdio                 # Hub 经 SSH / 本机 spawn 使用
lares-node version                       # {"version","protocol"}
lares-node doctor                        # 打印 hello JSON 后退出（只读探测）
lares-node self-update --from <path> --sha256 <hex>
```

`self-update` 校验 sha256 后原子 rename 到 `~/.local/share/lares-node/bin/lares-node-<sha12>`，并把 `current` 软链指过去。

## 执行器

- 默认 `hybrid`（`LARES_NODE_EXECUTOR` 未设置时）：优先通过 `herdr`（`~/.config/herdr/herdr.sock` 或 `HERDR_SOCKET`）托管主流 Coding Agent，并在 `herdr` 不可用、运行时不被 `herdr` 支持或显式指定 `pty_mode=raw` 时自动降级/路由至 `native` PTY 执行器。
- `LARES_NODE_EXECUTOR=herdr`：纯 Herdr 执行器。每个 RPC 请求一条短连接；事件走独立 `events.subscribe` 广播连接，断线发 `observability_disconnected` 并指数退避重连，断开期间每 5s 轮询快照做 diff。
- `LARES_NODE_EXECUTOR=native`：Unix `/dev/ptmx` 原生 PTY + 内置 VT100 屏幕模型（`CGO_ENABLED=0`），支持 `terminal.input_raw`、`terminal.resize`（`TIOCSWINSZ`）与 256 KiB 原始字节环形缓冲。
- `terminal.attach` 支持 `raster`（≤4 帧/s 差分快照）、`raw`（原始 PTY 字节流，32 KiB 合并）与 `auto` 模式。

## 其他能力

- 遥测：linux 读 `/proc`，darwin 读 `sysctl`/`vm_stat`，每 10s 一个 `sample`。
- `git.status` / `git.diff` / `git.bundle` / `git.apply`：`git.bundle` 使用临时 index（`GIT_INDEX_FILE`）不污染用户工作区；`git.apply` 要求目标工作区干净。
- `fs.roots` / `fs.list` / `fs.search` / `fs.read`：只读文件访问，默认阻断 `.ssh/`、`.env*`、`*.pem`、`*.key` 等敏感路径与符号链接逃逸。
- `ports.list` 与 `tunnel.{open,data,ack,close}`：监听端口发现与流控复用隧道（默认仅允许回环地址）。
- `transcript.read`：安全读取本地 `pi`/`claude`/`codex` JSONL 会话日志。
- `quota.read`：解析本地会话配额（不含令牌/邮箱）。

## 构建与测试

```bash
make build      # 或 ./build.sh：linux/darwin amd64+arm64、windows amd64 -> dist/ + .sha256
make test vet   # CGO_ENABLED=0 go test ./... ; go vet ./...
```

版本通过 `-ldflags "-X main.version=..."` 注入，默认 `0.1.0`。
