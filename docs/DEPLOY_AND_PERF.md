status: frozen
owner: agent/lares
updated: 2026-12-08
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# Lares 部署、Web vNext 构建与控制面性能基线

本文档说明 Lares 的三目标镜像构建（`lares-web` / `lares-api` / `lares-aio`）、网关无关静态前端模板（Caddy 默认 + Nginx 等价模板）、双 Compose 编排（多容器生产拓扑与单容器 AIO），以及 `perf/k6/` 压测套件与实测基线。

## 1. 三目标多阶段 `Dockerfile`

根目录 `Dockerfile` 在保留 `node`、`node-builder`、`workspace`、`web`、`server-deps` 构建阶段的基础上，提供三个明确发布目标：

| 目标 (`--target`) | 基础镜像 | 包含内容 | 静态托管 | 端口 | 健康检查 |
| --- | --- | --- | --- | --- | --- |
| `lares-web` | `caddy:2-alpine` | `/srv`（`apps/web/dist`）+ `deploy/gateway/Caddyfile` | Caddy 静态托管 + 反代 | `8080` | `GET /gateway-healthz` |
| `lares-api` | `oven/bun:1.4.2` | 纯无头 API 控制面 + `lares-node`（不含 `web-dist`） | `LARES_SERVE_STATIC=false` | `8787` | `GET /readyz` |
| `lares-aio`（默认） | `oven/bun:1.4.2` | API + 内嵌 `/app/web-dist` + PGlite + `lares-node` | `LARES_SERVE_STATIC=true` | `8787` | `GET /healthz` |

`lares-aio` 位于 `Dockerfile` 末尾，保证既有 `docker build .` 命令默认产出完整单容器 AIO 镜像，保持向后兼容。

```bash
# 按目标分别构建
docker build --target lares-web -t lares-web:local .
docker build --target lares-api -t lares-api:local .
docker build --target lares-aio -t lares-aio:local .
```

## 2. 网关无关静态前端模板（`deploy/gateway/`）

静态资源与控制面 API 通过反代解耦，默认提供 Caddy v2 模板，并提供等价 Nginx Alpine 模板便于任意边缘网关替换：

- [`deploy/gateway/Caddyfile`](../deploy/gateway/Caddyfile)（默认，已内置进 `lares-web`）：
  - 静态托管 `/srv`，启用 `encode zstd gzip`；
  - `/assets/*` 强缓存：`Cache-Control: public, max-age=31536000, immutable`；
  - `/`、`/index.html`、`/sw.js`、`/manifest.webmanifest` 禁用强缓存：`Cache-Control: no-cache`；
  - SPA 回退：`try_files {path} /index.html`；
  - 反代 `/v1/*`、`/api/v1/*`、`/ws/*`、`/healthz`、`/readyz`、`/metrics` 至 `{$LARES_API_UPSTREAM:api:8787}`；
  - SSE 流路径（`/v1/events*`、`/v1/workbench/stream`、`/v1/proactive/events`、`/v1/fleet/events`、`/v1/ecosystem/jobs/events` 或携带 `Accept: text/event-stream`）强制 `flush_interval -1` 零缓冲与 `X-Accel-Buffering: no`；
  - 内置安全响应头（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`）与独立 `/gateway-healthz` 探针。
- [`deploy/gateway/nginx.conf`](../deploy/gateway/nginx.conf)（Nginx Alpine 等价模板）：
  - 提供等价 `gzip`、`/assets/` 不可变缓存、`index.html`/`sw.js` `no-cache`、SPA `try_files`、`proxy_http_version 1.1`、WebSocket `Upgrade`/`Connection` 与 `proxy_buffering off` 零缓冲。

### Preview Origin 安全隔离

Fleet Web 预览转发（`*.LARES_PREVIEW_DOMAIN`）必须部署在独立于 Hub 主站的 Origin/子域，严禁与主站共享 Cookie 域，防止将主站 `pa_session` Cookie 或 `localStorage` 暴露给被预览工作负载。

## 3. 双 Compose 编排

### 3.1 多容器生产拓扑（`docker-compose.yml`）

- `db`：`postgres:17`，内置连接与缓冲调优参数（`max_connections=200`、`shared_buffers=256MB`、`effective_cache_size=768MB`、`work_mem=8MB`、`wal_buffers=16MB`）。
- `api`：`target: lares-api`，仅在 `lares-net` 内网暴露 `8787`，`LARES_SERVE_STATIC=false`，等待 `db` 健康后启动并以 `/readyz` 作为健康检查。
- `gateway`：`target: lares-web`，仅对外暴露 `${LARES_PORT:-8080}:8080`，将动态请求反代至 `api:8787`。
- `k6`（`profiles: ["perf"]`）：`grafana/k6:latest`，只读挂载 `./perf/k6:/scripts:ro`。

```bash
# 启动生产多容器拓扑（使用 0600 权限的 .env.prod，避免仓根 .env 污染本地测试）
docker compose --env-file .env.prod up -d --build
```

### 3.2 单容器 All-in-One（`compose.aio.yml`）

适合单机快速体验、个人 NAS 或无需外部 PostgreSQL 的场景，默认使用内嵌 PGlite（`PA_PERSISTENCE=pglite`）与内嵌 Web UI（`LARES_SERVE_STATIC=true`）：

```bash
PA_SETUP_CODE=your-setup-code docker compose -f compose.aio.yml up -d --build
```

## 4. k6 压测套件（`perf/k6/`）

套件包含 4 个 ES module 脚本（详见 [`perf/k6/README.md`](../perf/k6/README.md)）：

| 脚本 | 场景 | 默认负载 | 关键 SLO 门禁 |
| --- | --- | --- | --- |
| `perf/k6/smoke.js` | 核心只读接口冒烟 | 10 VUs / 30s | `p(95) < 150ms`、`p(99) < 350ms`、错误率 `< 1%` |
| `perf/k6/load.js` | 控制面阶梯压测 | 20 → 100 → 200 VUs | `p(95) < 150ms`、`p(99) < 350ms`、错误率 `< 0.5%` |
| `perf/k6/sse-ws-soak.js` | 游标续传与 WS 心跳长跑 | 20 VUs / 2m | `p(95) < 200ms`、续传成功率 `> 99%` |
| `perf/k6/gateway-static.js` | 静态网关与强缓存资产吞吐 | 50 VUs / 30s | `p(95) < 20ms`、`p(99) < 50ms`、错误率 `< 0.1%` |

```bash
# 通过 Compose perf profile 运行压测
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/smoke.js
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/load.js
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/gateway-static.js
docker compose --env-file .env.prod --profile perf run --rm k6 run /scripts/sse-ws-soak.js
```

## 5. 本地无头 `lares-api` 实测基线（2026-12-01）

- **测试环境说明**：本机未安装 `k6` CLI 且无可用 Docker daemon（已安装 `caddy` v2 并完成 `caddy validate --config deploy/gateway/Caddyfile --adapter caddyfile` 零告警通过）。因此使用 Bun 并发压测客户端（25 并发 × 每端点 500 请求）对真实启动的无头 `lares-api`（`LARES_SERVE_STATIC=false`，`PA_PERSISTENCE=memory`，监听 `127.0.0.1:28992`）进行实测；同时验证了无头模式下 `GET /` 正确返回 `404 not_found` 且 `GET /readyz` 返回 `status: "ready"`。

| 端点 | 并发 / 请求数 | 错误率 | 实测 RPS | P50 (ms) | P95 (ms) | P99 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /healthz` | 25 / 500 | 0% | 59,076.9 | 0.381 | 0.857 | 1.284 |
| `GET /readyz` | 25 / 500 | 0% | 87,411.3 | 0.232 | 0.501 | 0.631 |
| `GET /v1/workbench/snapshot` | 25 / 500 | 0% | 40,202.6 | 0.496 | 1.328 | 1.449 |
| `GET /v1/workbench/events?since=0` | 25 / 500 | 0% | 109,878.0 | 0.193 | 0.379 | 0.399 |
| `GET /v1/system/metrics` | 25 / 500 | 0% | 3,696.4 | 6.541 | 7.774 | 13.108 |

所有实测指标均远优于 `load.js` 预设门禁（`p(95) < 150ms`、`p(99) < 350ms`、错误率 `< 0.5%`）。完整脱敏验证证据保存在本地 `temp/integration-test-runs/`。

## 6. Web vNext 构建与同步基线

| 项目 | R1–R5 交付基线 | 复核口径 |
| --- | --- | --- |
| Web 源码 | 136,850 → 37,054 行，减少 72.9% | Git 中 `apps/web/src` 的全部跟踪文件，从 `2142dfd` 到 `e97c107` |
| Web 生产构建 | 约 300 ms | 交付时记录的本机构建样本；机器、依赖缓存及工具版本会影响时长 |
| 入口 JS | 86.3 KiB raw / 25.4 KiB gzip | `dist/assets/index-*.js` 单个入口块，不含 vendor、按需路由和 Fleet 终端 |
| 样式 | 131.2 KiB | `apps/web/dist/assets` 中全部 CSS 文件的原始大小之和 |

在仓根用生产构建复核入口与样式。门禁按 1,024 字节换算，入口 raw/gzip 上限分别为 500/250 KiB，CSS 总量上限为 250 KiB。首屏的实际传输量还要计入依赖块和 CSS。[体积门禁](../scripts/check-bundle-budget.mjs)

```bash
bun run build:web
node scripts/check-bundle-budget.mjs
bun run --cwd apps/web check:ui-debt
```

**首次加载与复查。** `GET /v1/ui/snapshot` 保留全量合同；例如 `?sections=bots,agent_teams` 只投影指定切片，`loaded_sections` 声明实际加载项。缺省切片仍是未知。服务端在发出或恢复事件时维护 `ownerEventSeq`，以 O(1) 读取 owner 的投影版本。Weak ETag 按规范化后的响应内容计算；客户端携带匹配的 `If-None-Match` 时返回 304 空正文，向支持 gzip 的客户端压缩新的 200 响应。[快照实现](../server/src/goals/snapshot.ts) · [响应协商](../server/src/http/responses.ts)

**增量更新与恢复。** 常驻 `/v1/ui/events` 采用 push-wake SSE。服务端先订阅再回放，之后直接投递新事件，空闲时发送注释心跳。客户端以 `Last-Event-ID` 续传、去重，遇到 410 `cursor_expired` 时重新取快照。Bot、chat、team 等可修补事件只更新固定数量的相关集合，即 O(1) 个切片，避免每个事件重取整份快照。集合内部的 `findIndex` 和不可变数组复制仍有 O(n) 成本。[服务端事件流](../server/src/http/server.ts) · [客户端事件处理](../packages/client-core/src/index.ts)

**UI 债门禁。** R5 的 `rounded-arbitrary-gt-8`、`shadow-non-token`、`text-sub-12px` 基线分别为 26、5、64。`transition-all`、`animate-ping`、`backdrop-blur`、`bg-gradient`、`hardcoded-hex` 均为 0。正常检查逐项比较，任何增加都会失败；减少某一项不能抵销另一项增加。[基线文件](../apps/web/scripts/ui-debt-baseline.json)
