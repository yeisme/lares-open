status: frozen
owner: agent/lares
updated: 2026-11-19
openspec: —

# Lares Fleet 合同（lares.fleet.v1 / lares.node.v1）

Hub = 现有 Lares 后端（`src/fleet/*`）。Node = 每台机器上的 `lares-node`（Go，`node/`）。
客户端只连 Hub；Hub 经 SSH（远端）或直接 spawn（本机）与 Node 通过 stdio 说 `lares.node.v1`。
规范状态只在 Hub；herdr 原始状态只是观测数据。

## 1. lares.node.v1（Hub ↔ Node，stdio）

帧：每帧一行 JSON（NDJSON，`\n` 结尾，单帧 ≤ 4 MiB）。Node 不监听任何端口。

```jsonc
// 请求（Hub→Node）            // 响应（Node→Hub）
{"t":"req","id":7,"method":"agents.list","params":{}}
{"t":"res","id":7,"result":{...}}            // 或 {"t":"res","id":7,"error":{"code":"herdr_unavailable","message":"..."}}
// 事件（Node→Hub，无 id）
{"t":"evt","event":"sample","data":{...}}
```

握手：Node 启动后先发 `{"t":"evt","event":"hello","data":Hello}`；Hub 若协议不兼容则关闭。

```ts
type Hello = {
  protocol: 'lares.node.v1'
  node_version: string            // semver，如 0.1.0
  machine_id: string              // /etc/machine-id 或首次生成存 ~/.config/lares-node/id 的稳定 id
  hostname: string
  os: 'linux' | 'darwin' | 'windows'
  arch: 'amd64' | 'arm64'
  kind_hint: 'server' | 'desktop' | 'laptop' | 'vm' | 'container' | 'unknown'
  executor: 'herdr' | 'native'
  herdr: { available: boolean; version?: string; protocol?: number; socket?: string }
  runtimes: { kind: string; path: string; version?: string }[]   // 在 PATH 上找到的 agent CLI：claude codex pi opencode gemini grok kimi hermes ...
  capabilities: string[]          // 'telemetry' 'agents' 'terminal.mirror' 'worktree' 'git.bundle' 'quota.local' 'drain'
}
```

方法：

| method | params | result |
|---|---|---|
| `ping` | `{}` | `{ now: string }` |
| `telemetry.sample` | `{}` | `Sample` |
| `agents.list` | `{}` | `{ agents: NodeAgent[], observability: 'connected'\|'observability_disconnected' }` |
| `agents.start` | `{ cwd, runtime, name, prompt?, worktree?: { branch?, base? } }` | `{ agent: NodeAgent }` |
| `agents.prompt` | `{ terminal_id, text }` | `{ delivered: boolean }` |
| `agents.stop` | `{ terminal_id }` | `{ stopped: boolean }` |
| `agents.read` | `{ terminal_id, source?: 'visible'\|'recent', lines?, format?: 'text'\|'ansi' }` | `{ text: string }` |
| `terminal.attach` | `{ terminal_id, format: 'ansi' }` | `{ stream_id }` 之后 Node 推 `evt terminal.frame` |
| `terminal.detach` | `{ stream_id }` | `{}` |
| `terminal.input` | `{ terminal_id, text?: string, keys?: string[] }` | `{}` |
| `git.status` | `{ cwd }` | `{ branch, dirty: number, ahead, behind, head }` |
| `git.bundle` | `{ cwd }` | `{ bundle_b64, patch, base, branch }`（未提交改动 = `git diff HEAD --binary` + 未跟踪文件） |
| `git.apply` | `{ cwd, bundle_b64, patch, branch }` | `{ applied: boolean }` |
| `quota.read` | `{}` | `{ accounts: QuotaAccount[] }` |
| `node.drain` | `{ timeout_ms }` | `{ drained: boolean, busy_agents: number }` |

事件：`hello`、`sample`（每 10s）、`agent.status`（`{ agent: NodeAgent }`，状态变化时）、`agent.removed`（`{ terminal_id }`）、`observability`（`{ state }`）、`terminal.frame`（`{ stream_id, terminal_id, seq, text }`，整屏 ANSI，内容变化才推，≤ 4 帧/s）。

```ts
type Sample = { at: string; cpu_pct: number; mem_pct: number; load1: number; ncpu: number; disk_pct?: number; uptime_s: number }
type NodeAgent = {
  terminal_id: string; pane_id?: string; workspace_id?: string; name?: string
  agent: string                      // pi / claude / codex / ...
  status: 'idle' | 'working' | 'blocked' | 'done' | 'unknown'
  cwd?: string; title?: string; session_path?: string
  state_change_seq?: number; updated_at: string
}
type QuotaAccount = {
  provider: 'openai' | 'anthropic' | 'google' | 'xai' | 'other'
  account_label: string              // 本地展示用，不含邮箱/令牌；Hub 不外发
  windows: { kind: 'burst_5h' | 'daily' | 'weekly' | 'monthly' | 'credits'; used_pct?: number; resets_at?: string; source: 'measured' | 'header' | 'estimated' }[]
}
```

`cwd` 参数可以以 `~/` 开头，由 Node 按本机 home 展开（Hub 不知道远端 home 路径）。

错误码：`herdr_unavailable` `not_found` `invalid_argument` `unsupported` `busy` `internal`。
herdr 不可达 → `agents.list` 返回空 + `observability:'observability_disconnected'`，不是错误。

## 2. lares.fleet.v1（客户端 ↔ Hub HTTP，owner 由现有鉴权解析）

所有响应带 `schema`。写操作要 `Idempotency-Key`（缺失 400 `idempotency_key_required`；终端票据除外）。同一 key 在 `LARES_FLEET_IDEMPOTENCY_TTL_MS`（默认 24 小时）内重放首次结果，过期后按新请求处理。

访问门槛（在任何路由之前判断）：
- `PA_AUTH_MODE=dev_owner` 时只接受回环地址的客户端，否则 403 `fleet_requires_auth`（读与终端 WebSocket 同样受限）。
- 写与终端升级若带 `Origin`，必须同源、属于 `LARES_FLEET_ALLOWED_ORIGINS` 或回环来源，否则 403 `origin_forbidden`。响应只回显可信 `Origin`，不发 `*`。
- 派发、`prompt`、`move` 在运行时总开关或设备锁打开时返回 423 `kill_switch_active` / `device_locked`。

- `GET /v1/fleet` → `FleetOverview`
- `GET /v1/fleet/machines` → `{ schema:'lares.fleet.machines.v1', machines: Machine[] }`
- `POST /v1/fleet/machines/probe` `{ ssh_target, label? }` → `{ probe_ref, ssh_target, host_key_fingerprint, host_key_type }`（只取指纹，`ssh-keyscan`，不登录）
- `POST /v1/fleet/machines` `{ probe_ref, confirm_fingerprint, label? }` → `{ machine: Machine }`（指纹必须与 probe 一致否则 409 `fingerprint_mismatch`；随后安装/连接异步进行，进度看 `install`）
- `POST /v1/fleet/machines/:ref/update` `{ force?: boolean }` → `{ machine }`（force 需机器处于 `drain_timeout`）
- `POST /v1/fleet/machines/:ref/restart` → `{ machine }`
- `DELETE /v1/fleet/machines/:ref` → `{ removed: true }`（不能删本机）
- `GET /v1/fleet/telemetry?window=1h` → `{ schema:'lares.fleet.telemetry.v1', series: { machine_ref, points: Sample[] }[], throughput: { bucket_start, started, done }[] }`
- `GET /v1/fleet/threads?machine=&bot=` → `{ schema:'lares.fleet.threads.v1', threads: FleetThread[] }`
- `POST /v1/fleet/threads` `{ machine_ref?: string|'auto', cwd, runtime, prompt, title?, bot_ref?, worktree?: { branch?, base? } }` → `{ thread, placement: Placement }`
- `POST /v1/fleet/threads/:ref/prompt` `{ text }` → `{ thread }`
- `POST /v1/fleet/threads/:ref/stop` → `{ thread }`
- `POST /v1/fleet/threads/:ref/settle` → `{ thread }`（用户已看过：`reported`→`settled`）
- `POST /v1/fleet/threads/:ref/move` `{ target_machine_ref }` → `{ thread, moved_from }`
- `GET /v1/fleet/threads/:ref/read?lines=200` → `{ text }`
- `GET /v1/fleet/placement?runtime=&cwd=` → `{ candidates: Placement[] }`
- `GET /v1/fleet/quota` → `{ schema:'lares.fleet.quota.v1', accounts: (QuotaAccount & { machine_ref })[], attention: number, items: QuotaAttentionItem[] }`；`items` 是已过重置时间以外、`used_pct ≥ 80` 的窗口（满的在前），给调度台「需要你」用
  - 选机器按 runtime 对应的 provider 读额度（codex→openai、claude→anthropic、gemini→google、grok→xai；pi/opencode/hermes 等多 provider CLI 不计额度）；取该机器上最紧的未重置窗口：`≥100` 直接 `blocked:"额度已用完，HH:MM 重置"`，`≥80` 扣分并写「额度紧张」，否则按余量小幅加分并写「额度充足」；`estimated` 来源标「（估算）」。读不到就不计，绝不当 0
- `GET /v1/fleet/events?cursor=` → SSE，`data: FleetEvent`，事件 `machine.updated` `machine.removed` `sample` `thread.updated` `thread.removed` `quota.updated`；cursor 过期 410 `cursor_expired`
- `POST /v1/fleet/terminals/:thread_ref/ticket`（不要 `Idempotency-Key`）→ 201 `{ schema:'lares.fleet.terminal_ticket.v1', ticket, expires_at }`，`cache-control: no-store`；票据约 30 秒、只能用一次、绑定 owner 与线程；线程不存在或不属于该 owner 404。
- `GET /v1/fleet/terminals/:thread_ref/stream`（WebSocket；`?ticket=`，或同源 cookie；不接受 `access_token` 查询参数；票据无效 / 过期 / 用过 / 线程不符 401）：服务端发 `{ "type":"frame","seq","text" }`；客户端发 `{ "type":"input","text" }` 或 `{ "type":"keys","keys":[...] }`。每次输入记审计 `fleet.terminal.input`（只记长度，不记内容）。

```ts
type MachineState = 'connecting' | 'installing' | 'connected' | 'degraded' | 'offline' | 'updating' | 'drain_timeout' | 'error'
type Machine = {
  machine_ref: string                // 'mach_local' 为本机
  label: string; hostname?: string
  kind: 'server' | 'desktop' | 'laptop' | 'vm' | 'container' | 'unknown'
  is_local: boolean; is_hub: boolean
  ssh_target?: string                // 仅 owner 可见
  host_key_fingerprint?: string
  os?: string; arch?: string; node_version?: string; executor: 'herdr' | 'native'
  herdr?: { available: boolean; version?: string }
  runtimes: string[]
  state: MachineState; state_reason?: string
  install?: { step: 'probe' | 'upload' | 'verify' | 'start' | 'done' | 'failed'; message?: string }
  heat: 'cool' | 'warm' | 'burning'  // cpu≥85% 或 load1/ncpu≥1.5 → burning；≥60% / ≥0.9 → warm
  last_sample?: Sample
  counts: { running: number; needs_you: number; reported: number; total: number }
  connected_at?: string; last_seen_at?: string
}
type ThreadStatus = 'running' | 'needs_you' | 'reported' | 'settled' | 'idle' | 'stopped' | 'moved' | 'unknown'
type FleetThread = {
  thread_ref: string; machine_ref: string; terminal_id: string
  title: string; runtime: string     // agent 种类
  project?: string                   // cwd 的仓库名
  cwd?: string; branch?: string; dirty?: number
  bot_ref?: string                   // 由 Bot/管家派发时
  status: ThreadStatus               // working→running, blocked→needs_you, done(未看)→reported, idle→idle
  raw_status: NodeAgent['status']
  priority: number                   // needs_you 300 > running 200 > reported 100 > 其它 0，同级按 updated_at
  observability: 'connected' | 'observability_disconnected'
  dispatched_by?: 'user' | 'bot' | 'external'
  moved_to?: string
  created_at: string; updated_at: string
}
type Placement = { machine_ref: string; score: number; reasons: string[]; blocked?: string }
type QuotaAttentionItem = { machine_ref: string; provider: QuotaAccount['provider']; account_label: string; kind: QuotaAccount['windows'][number]['kind']; used_pct: number; resets_at?: string; source: 'measured' | 'header' | 'estimated' }
type FleetOverview = {
  schema: 'lares.fleet.v1'
  hub: { machine_ref: string; label: string; version: string }
  counts: { running: number; needs_you: number; reported: number; machines: number; machines_connected: number }
  machines: Machine[]
  threads: FleetThread[]
  quota_attention: number
  sampled_at: string
  cursor: number
}
type FleetEvent = { cursor: number; at: string; type: string; machine?: Machine; machine_ref?: string; sample?: Sample; thread?: FleetThread; thread_ref?: string }
```

## 3. 安全

- SSH：只用 key（`BatchMode=yes`、`PasswordAuthentication=no`），`StrictHostKeyChecking=yes` + Lares 自有 `known_hosts`（`$PA_DATA_DIR/fleet/known_hosts`），首次指纹必须用户在界面确认；`ControlMaster=auto` + `ControlPersist=60`。
- 远端安装：`~/.local/share/lares-node/bin/lares-node-<version>`，上传后校验 sha256，原子 rename；不需要 root；不开端口；只保留当前和上一个版本。
- 安装包摘要：本地二进制必须与 `.sha256` 旁注一致（`checksum_mismatch`）；每个版本 / 平台首次安装的摘要钉住，同版本换了二进制拒绝（`digest_changed`）；自动更新要求有旁注，否则机器 `degraded` / `digest_unpinned`。
- 强制更新：先 `node.drain`；超时进 `drain_timeout`，只有用户在界面再次确认 `force:true` 才替换，持锁执行。
- 终端写入、派发、迁移都需 owner 会话并写审计；Bot 经 MCP 派发也进审计，`needs_you` 汇入调度台。
- 不向任何第三方上报遥测；配额只存本地，账号只存展示标签。
