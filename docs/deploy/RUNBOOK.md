status: draft
owner: agent/lares
updated: 2026-11-19
openspec: —

# Lares Docker Compose 部署

## 环境变量分两份

生产变量放仓根 .env.prod，权限设为 0600。仓根不得放 .env。Bun 会自动加载仓根 .env，会把生产密钥带进 server 测试并污染本地命令，2026-11-19 实测导致 2 个 auth 测试误红。production 的 .env.prod 只给 Compose 使用，启动时使用 docker compose --env-file .env.prod up -d。部署主机已有 ~/yunwan/.env 时，从那里读取密钥和 setup code 后写入受保护的 .env.prod，不把具体值写进文档。

| 变量 | 部署用途 |
| --- | --- |
| COMPOSE_PROJECT_NAME | 设置为 lares-prod，隔离容器、网络与卷。 |
| PA_PORT | 设置为 28880，对应宿主机端口。 |
| PA_OWNER_REF | 首次认领的 owner。 |
| POSTGRES_PASSWORD | PostgreSQL 初始化密码。已有卷继续使用初始化时的密码。 |
| PA_SETUP_CODE | 首次认领码。从 ~/yunwan/.env 或 .env.prod 读取。 |
| PA_DEPLOY_SESSION_TOKEN | 可选运维探测和在线铸码凭证，来自已授权设备 session，只保存在本机 .env.prod。 |
| PA_SOCIAL_LIVE_LLM、PA_NATIVE_LIVE_LLM | 本次部署保持默认关闭。 |

production 拒绝 dev_owner 是特性说明，不是坑。NODE_ENV=production 下 PA_AUTH_MODE 必须是 session 或 proxy，server/src/main.ts 第 39 行硬拦，这是防呆闸门。Compose 为应用设置 PA_PERSISTENCE=postgres、PA_AUTH_MODE=session，并由 POSTGRES_PASSWORD 构造 DATABASE_URL。首次认领使用 PA_SETUP_CODE，后续设备由已登录设备发放配对码。内网入口使用 HTTP，远程传输会话凭证应走 SSH 隧道或 HTTPS。

## 实例、端口与卷

s101 的 Compose 项目名为 lares-prod，内网入口为 http://192.0.2.10:28880/。宿主机 28880/tcp 映射到应用容器 8787/tcp。PostgreSQL 通过 Compose 网络内的 db:5432 提供服务。开发实例使用独立的 28878/tcp。

端口与卷：PA_PORT 默认把宿主机端口映射到容器 8787，production 的宿主机对外端口在 .env.prod 中设置。pa-db 保存 PostgreSQL 鉴权和业务数据，pa-blobs 保存 Blob。docker compose down 会保留两个卷，不要为登录重置执行 docker compose down -v。

## 起停与构建

    docker compose --env-file .env.prod config --quiet
    docker compose --env-file .env.prod build
    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150
    docker compose --env-file .env.prod ps

Dockerfile 使用 Bun 1.4.2 读取当前 bun.lock，并从同一 workspace 构建 Web 静态产物。db 健康后启动 app。临时停止使用 docker compose --env-file .env.prod stop，恢复使用 docker compose --env-file .env.prod up -d --no-build --wait。

## 健康检查与身份验收

healthz 和 readyz 是两条探活。healthz 检查进程是否响应，readyz 检查持久化等依赖是否 ready。两条都通过后再进行身份验收。

    docker compose --env-file .env.prod ps --format json | head -3
    docker compose --env-file .env.prod exec -T app curl -fsS --max-time 5 http://localhost:8787/healthz
    docker compose --env-file .env.prod exec -T app curl -fsS --max-time 5 http://localhost:8787/readyz | jq -e '.status == "ready" and .checks.persistence.mode == "postgres"'

仅发送 X-User-Ref: dev_owner 时，生产接口返回 401 或拒绝该认证模式。有效 session 才能读取受保护 features。

在另一台内网主机验证宿主机地址。

    curl --noproxy '*' -fsS --max-time 8 http://192.0.2.10:28880/healthz
    curl --noproxy '*' -fsS --max-time 8 -o /dev/null -w '%{http_code}\n' http://192.0.2.10:28880/

## 回滚

回滚使用 docker compose --env-file .env.prod down，保留 lares-prod_pa-db 与 lares-prod_pa-blobs。切换到上一版已验证镜像或已提交源码后，继续使用同一个项目名、.env.prod 和卷，执行 docker compose --env-file .env.prod up -d --no-build --wait，再复查 /healthz 和 /readyz。不要执行 docker compose down -v。

## 排错

- 镜像拉取失败时，用 docker info --format 读取代理配置，再分别拉取 oven/bun:1.4.2、node:22-bookworm-slim、postgres:17。
- 镜像已拉取且构建步骤仍遇到网络错误时，使用 docker compose --env-file .env.prod build 并传入代理参数。
- 端口冲突时，用 ss -ltn 和 docker compose --env-file .env.prod port app 8787 识别监听。
- 权限或启动异常时，用 stat -c "%a %n" .env.prod 与 docker compose --env-file .env.prod config --quiet 核对配置。分享日志前移除 setup code、会话令牌和数据库连接串。
