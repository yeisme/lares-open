status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Lares Fleet Hub

合同见 [contract.md](./contract.md)。实现在 `src/fleet/`：Hub（本后端）经 stdio 与每台机器上的 `lares-node` 说 `lares.node.v1`，对客户端暴露 `lares.fleet.v1`（`/v1/fleet/*`）。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `LARES_FLEET_ENABLED` | 开 | `false` 整体关闭：`GET /v1/fleet` 返回空 `machines` 与 Hub 信息，写操作 404 `feature_disabled`，不 spawn 任何进程 |
| `LARES_FLEET_FIXTURE` | 关 | `1` 灌入 20 台合成机器 + 22 条线程（含 warm/burning、needs_you），不 spawn 任何进程，所有 owner 可见，供 UI 开发与 e2e |
| `LARES_NODE_BIN` | 空 | 本机 `lares-node` 路径；否则找 `<repo>/node/dist/lares-node-<os>-<arch>`；都没有则 `mach_local` 为 `error / node_binary_missing`（不会 `go run`） |
| `LARES_NODE_DIST` | `<repo>/node/dist` | 远端安装用的各平台二进制目录（`lares-node-<os>-<arch>`、`node/build.sh` 写的 `.sha256` 旁注、可选 `VERSION` 文件） |
| `LARES_NODE_VERSION` | `dist/VERSION` | Hub 期望的 node 版本；远端 hello 版本不同则走更新流程（每个期望版本只自动更新一次） |
| `LARES_FLEET_DIR` | `$PA_DATA_DIR/fleet` | 存放 `known_hosts`、ssh ControlPath 套接字与 `node-digests.json`（每个版本 / 平台首次安装时钉住的 sha256；目录 0700） |
| `LARES_FLEET_IDEMPOTENCY_TTL_MS` | 86400000 | fleet 写操作的 `Idempotency-Key` 在多久内重放首次结果；过期后同一个 key 按新请求处理，每 100 次写入顺带清理一次过期的 fleet key |
| `LARES_FLEET_TICKET_TTL_MS` | 30000 | 终端 WebSocket 票据有效期（上限 300000） |
| `LARES_SSH_BIN` / `LARES_SSH_KEYSCAN_BIN` | `ssh` / `ssh-keyscan` | 非标准安装位置 |
| `LARES_FLEET_QUOTA_MS` | 300000 | 配额轮询间隔 |
| `LARES_FLEET_POLL_MS` | 30000 | `agents.list` 兜底轮询间隔 |
| `LARES_FLEET_BACKOFF_MS` | `1000,60000` | 断线重连指数退避下限,上限 |
| `LARES_FLEET_ALLOWED_ORIGINS` | 空 | 逗号分隔的额外可信 Origin（例如另一域名上的 Web 客户端）；同源与 `localhost` / `127.0.0.1` 来源默认可信 |
| `LARES_FLEET_BOT_DISPATCH` | 开 | `off` 时 Bot 经 MCP 的 `lares_fleet_dispatch` 一律拒绝（`bot_dispatch_disabled`） |
| `LARES_FLEET_ALLOW_DUPLICATE_MACHINE` | 未设 | 设为 `1` 时允许同一台机器（相同 `machine_id`）登记两次；只用于把 Hub 本机再经 SSH 加一次做联调 |

## 添加一台机器

1. 在本机 `~/.ssh/config` 为目标写一个 Host 别名（只支持别名或 `user@host`，不接受 `host:port` 和任何 `-` 开头的值），并保证已能用密钥免密登录。
2. 客户端 `POST /v1/fleet/machines/probe {ssh_target}`：Hub 用 `ssh-keyscan` 只取主机指纹（不登录），返回 `SHA256:...`。
3. 用户在界面核对指纹后 `POST /v1/fleet/machines {probe_ref, confirm_fingerprint}`；指纹与 probe 不一致返回 409 `fingerprint_mismatch`。确认后才把该条 key 写入 Lares 自有 `known_hosts`。
4. 安装与连接异步进行，进度看 `machine.install.step`（`upload → verify → start → done`）；之后断线自动重连。
5. 同一台机器只能登记一次：握手时若 `machine_id` 已属于另一台已登记机器，新登记进入 `error`（`duplicate_machine: same machine as <label>`），不投影线程。

## 派发与迁移

- 派发：新建 herdr workspace 后等 shell 就绪（`agent_pane_busy` 重试 ≤15s），再等 runtime 启动成为具名 agent（`agent_not_ready` 重试 ≤30s）后投递 prompt；启动失败会关掉刚建的 workspace。
- 迁移：源机器打包 HEAD（git bundle）+ 未提交改动（含未跟踪文件），目标机器总是落到新目录 `~/lares-worktrees/<project>-<id>`（不写进目标上已有的同名检出，避免重置用户分支），再带交接摘要启动 agent，源线程标 `moved`。

所有写请求都要 `Idempotency-Key`（终端票据 `POST .../ticket` 除外：它不改任何状态，每次都发新票）。

## native 执行层

没装 herdr 的机器可以让 `lares-node` 自己在 PTY 里跑 agent CLI：node 进程环境里设 `LARES_NODE_EXECUTOR=native`（`hello.executor` 为 `native`，`herdr.version` 为 `native`）。默认仍是 herdr。

- 运行时 kind 直接当 `PATH` 上的可执行文件（`claude`、`codex`、`pi`、`opencode`、`gemini`…），找不到返回 `not_found`；cwd、200x50 窗口；`worktree` 请求会在 cwd 所在仓库的 `.lares-worktrees/<分支>` 下执行 `git worktree add`（并写入 `info/exclude`，不弄脏仓库）。
- 终端：stdlib 的 `/dev/ptmx`（Linux/macOS），无 cgo、无第三方依赖；Windows 构建通过，但 `start` 返回 `unsupported`。
- 屏幕：内置最小 VT 解析（光标移动、清屏/清行、滚动区、alt screen、SGR 原样保留）。`visible` 渲染当前屏；`recent` 为滚动历史 + 当前屏的最后 N 行（text 去 ANSI）；`terminal.attach` 帧是整屏 ANSI（以清屏+归位开头），内容不变不推，≤ 4 帧/s。
- 状态只按事实判断：3s 内有输出为 `working`，否则 `idle`；屏幕末尾 12 个非空行出现审批提示（`(y/n)`、`Do you want to proceed/…`、`Would you like to run the following command`、`Allow this/once/always/command`、`Approve this/the/once/all`、`Press enter to confirm`）才是 `blocked`；进程退出码 0 为 `done`，非 0 或被信号杀掉为 `unknown`。退出但未被停止的 agent 保留 30s 后才发 `agent.removed`；`agents.stop` 先对进程组发 SIGTERM，5s 后 SIGKILL，随即移除。观测恒为 `connected`；`node.drain` 沿用同一状态语义。
- `prompt` 等到 CLI 第一次有输出（最多 3s）再写入文本，稍候补 `\r`；`terminal.input` 支持 `enter/esc/tab/shift-tab/up/down/left/right/backspace/ctrl-c/ctrl-<字母>` 等键名。
- 限制：agent 属于 node 进程，node 退出（升级重启也算）会让 PTY 关闭、agent 收到 SIGHUP——不像 herdr 那样能活过 node；无会话文件路径（`session_path`）、无标题；`blocked` 只认上面那几种提示，漏判只会显示成 working/idle；VT 解析不是完整终端（无鼠标、无备用字符集），宽字符只按 CJK/emoji 常见区段估算；脚本类 CLI 在 `recent` 里的历史上限 5000 行。

## 安全

- 远程访问必须有真实鉴权：`PA_AUTH_MODE=dev_owner`（身份靠请求头自报）时，所有 `/v1/fleet/*`（含读与终端 WebSocket）只接受回环地址来的连接，否则 403 `fleet_requires_auth`。要让别的设备连 Hub，用 `session` 或 `proxy`。
- 写操作与终端升级带 `Origin` 时必须同源、在 `LARES_FLEET_ALLOWED_ORIGINS` 里、或是回环来源，否则 403 `origin_forbidden`；fleet 响应不返回 `access-control-allow-origin: *`，只回显可信来源。
- 运行时总开关（`killSwitches.runtime`）或设备锁打开时，派发、追加 prompt、迁移一律 423（`kill_switch_active` / `device_locked`），用户与 Bot 同样受限。
- Bot（MCP）只能 `read` / `wait` 由 Bot 派发的线程（`thread_not_bot_owned`）；`bot_ref` 由调用方自报，审计里标 `bot_ref_source: claimed`。同一 `idempotency_key` 换了参数返回 409 `idempotency_conflict`。
- 迁移落地时，目标目录只有在它自己就是仓库根时才当已有仓库；位于别的仓库（如家目录的 dotfiles 仓库）里面时会新建独立仓库，绝不在父仓库上 checkout。
- 删除机器会从 Lares 的 `known_hosts` 删掉该主机的 key；再加回来要重新核对指纹。`LARES_FLEET_DIR` 每次启动都收紧到 0700。
- 只用 SSH 密钥：`BatchMode=yes`、`PasswordAuthentication=no`、`StrictHostKeyChecking=yes` + 自有 `known_hosts`；`ControlMaster=auto`、`ControlPersist=60`。
- 子进程一律 argv 数组 spawn，用户输入不经 shell；`ssh_target` 仅允许 `[A-Za-z0-9._@:-]`，≤255，且不能以 `-` 开头、不能是 `host:port`。
- 远端二进制装到 `~/.local/share/lares-node/bin/lares-node-<version>`：上传到 `.tmp`、校验 sha256、`chmod`、原子 `mv`；不需要 root，不开端口。装完只留当前版本和上一个版本（回滚用），更旧的删掉；正在上传的 `.tmp` 不动。
- 本地二进制先对 `.sha256` 旁注：不一致拒绝（`checksum_mismatch`）。每个版本 / 平台第一次装上的 sha256 钉在 `node-digests.json`，同一个 `VERSION` 下二进制变了拒绝（`digest_changed`，要发新二进制就升版本）。自动更新必须有旁注，没有就把机器标 `degraded`（`digest_unpinned`），不排空、不替换。
- 更新：先 `node.drain`（60s）；仍有忙碌 agent 则进入 `drain_timeout`，只有用户再次确认 `force:true` 才替换，且按机器持锁执行。
- 终端 WebSocket 只对 owner 开放；不再接受 URL 里的 `access_token`（长期令牌会留在代理和历史日志里）。客户端先 `POST /v1/fleet/terminals/:thread_ref/ticket` 换一张约 30 秒、只能用一次、绑定 owner 与线程的票据，再连 `.../stream?ticket=`；`session` 与非生产 `dev_owner` 认票据，`proxy` 以代理身份为准；同源浏览器仍可直接用 cookie。带 `Origin` 时必须同源。输入审计只记长度（`fleet.terminal.input`，按线程每分钟合并），不记内容。
- 派发 / 迁移 / 停止 / 机器增删都写审计；Bot 经 MCP（`lares_fleet_*`）派发标记 `dispatched_by=bot`。
- 不向任何第三方上报遥测；配额只保存 provider、展示标签与窗口数值。
- herdr 观测断开只把线程标记 `observability_disconnected`，不会让线程失败。

## 测试

`bun test tests/fleet-*.test.ts`：用假 node（`tests/helpers/fake-lares-node.ts`）和假 `ssh` / `ssh-keyscan` 覆盖整条链路，不需要真实机器。
