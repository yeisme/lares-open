# personal-assistant-fleet-hub-v1：Lares Fleet Hub 与 lares-node

## Why

根 change `lares-fleet-v1`：Hub 通过 SSH 管理多台机器上的 coding agent，取代每台机器各开一个 herdr 的用法。合同见 `docs/fleet/contract.md`。

## What Changes

- 新增 `node/`：Go 写的 `lares-node`（`lares.node.v1`，stdio、不监听端口），先包一层本机 herdr。
- 新增 `src/fleet/*`：机器登记、SSH 探测/安装/重连/升级、线程投影、选机器、迁移、配额、SSE `/v1/fleet/events`、终端 WebSocket、`/v1/fleet/*` 路由。
- `src/mcp.ts` 新增 `lares_fleet_list/dispatch/read/wait`。
- `LARES_FLEET_FIXTURE=1` 种入 20 台合成机器，供界面开发和 e2e 使用。

## Non-Goals

不碰 `src/steward/*`；不做 E2EE 中继；不在生产机器上安装。
