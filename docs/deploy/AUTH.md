status: draft
owner: agent/lares
updated: 2026-11-19
openspec: —

# 生产鉴权开通与设备管理

本文适用于 PA_AUTH_MODE=session 的生产 Compose 实例。生产密钥和 setup code 只从部署主机的 ~/yunwan/.env 或仓根 .env.prod 读取，本文不记录任何具体值。

## 首次开通

1. 在 .env.prod 中设置 PA_SETUP_CODE。值从 ~/yunwan/.env 或仓根 .env.prod 读取，不写入文档、工单或聊天。
2. 显式使用生产环境文件启动并检查服务。

    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150
    docker compose --env-file .env.prod exec -T app curl -fsS --max-time 5 http://localhost:8787/healthz

3. 浏览器打开部署入口，在登录页选择“用配对码”或“初始化”，输入 PA_SETUP_CODE，填写设备名称并提交。该操作调用 POST /v1/auth/bootstrap，成功后浏览器得到首个设备 session。
4. 首次成功后 setup code 不用于日常登录。日常登录使用已登录设备铸造的一次性配对码。

容器内客户端通常来自 Docker 网桥地址，不是 127.0.0.1。因此 bootstrap 的 loopback 放行在浏览器或其他容器访问时不适用，必须输入 PA_SETUP_CODE。

## 日常登录与铸造配对码

在线铸码只能通过已登录会话调用运行中实例的 POST /v1/auth/pairing-codes。请求需要 Authorization Bearer 或 session cookie。

    curl --config - -fsS --max-time 8 \\
      -X POST \\
      -H 'content-type: application/json' \\
      -H 'Authorization: Bearer <已登录设备 token>' \\
      -d '{"device_name":"new-device"}' \\
      http://127.0.0.1:28880/v1/auth/pairing-codes

脚本 scripts/deploy/rotate-pairing-code.sh 从 .env.prod 读取 PA_DEPLOY_SESSION_TOKEN，通过已登录会话调用同一接口并打印返回的 code。新设备在登录页选择“用配对码”，输入 code。配对码单次有效，默认五分钟过期，最多同时保留五个未使用码。

没有可用的已登录 session 时，必须先停止服务再跑 CLI，完成后重新启动服务。

    docker compose --env-file .env.prod stop app
    docker compose --env-file .env.prod run --rm --no-deps app bun run src/cli.ts auth pairing-code
    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150

CLI 直连数据库，运行中的服务不会重读 auth store。服务运行期间执行 CLI 会把码写进数据库，但当前实例仍会判定该码无效。在线铸码走已登录会话，离线 CLI 铸码必须停服并在之后重启。

### 修法评估（本次不实现）

低成本方案一是在认证或创建配对码前按节流间隔从数据库增量 reload。方案二是增加仅内部使用的 reload 接口，让运维操作显式触发 reload。方案一增加数据库读、缓存并发和失效边界，方案二增加受保护运维面、权限校验和审计要求。两者都会改变当前内存优先语义，需要单独安全评审、并发测试、审计设计和回滚方案，本次只记录方案不改 auth 安全面代码。

## 设备管理

### 列出设备

在已登录浏览器的设备管理页查看，或调用：

    curl --cookie 'pa_session=<已登录 cookie>' --fail --silent --show-error \\
      http://127.0.0.1:28880/v1/auth/devices

响应包含 device_id、名称、创建时间、最近活动时间和当前设备标记。服务停止后也可用 CLI 读取数据库：

    docker compose --env-file .env.prod stop app
    docker compose --env-file .env.prod run --rm --no-deps app bun run src/cli.ts auth devices
    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150

### 吊销设备

优先在已登录设备的设备管理页吊销目标设备，或调用：

    curl --cookie 'pa_session=<已登录 cookie>' --fail --silent --show-error \\
      -X DELETE http://127.0.0.1:28880/v1/auth/devices/<device_id>

吊销当前设备会立即清除当前 session。CLI 方式需要停止服务，执行 pa auth revoke <device_id> 后再启动服务。

## 忘记所有设备时重置

### 只删 auth 表，保留业务数据

先停止 app，再连接同一 PostgreSQL，清空 auth_devices、auth_pairing_codes 和 auth_owners。服务下次启动时会自动重建表。

    docker compose --env-file .env.prod stop app
    docker compose --env-file .env.prod exec -T db psql -U pa -d pa -v ON_ERROR_STOP=1 \\
      -c 'TRUNCATE TABLE auth_devices, auth_pairing_codes, auth_owners;'
    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150

这会让所有现有设备 session 失效，删除所有设备和配对码，并允许再次使用 PA_SETUP_CODE 初始化。Bot、Goal、运行记录、Blob 和其他业务表保留。

### 清空 pa-db 卷

只有确认要抹掉整个 PostgreSQL 数据库时才使用。该操作删除鉴权数据以及所有 PostgreSQL 业务数据，包含 Bot、Goal、运行记录和其他持久化表。

    docker compose --env-file .env.prod down
    docker volume rm lares-prod_pa-db
    docker compose --env-file .env.prod up -d --no-build --wait --wait-timeout 150

卷名以 docker volume ls 的实际输出为准。不要在只想重置登录时执行 docker compose down -v。完成后按首次开通路径操作。

## 四个实测坑

- PA_AUTH_MODE 默认是 session。NODE_ENV=production 下拒绝 dev_owner 是正确的安全闸门，是特性说明，不是 bug。
- 容器内客户端是 Docker 网桥 IP，不是 127.0.0.1。bootstrap 的 loopback 放行用不上，必须使用 PA_SETUP_CODE。
- 运行中服务不会重读 CLI 直连数据库写入的配对码。在线铸码走已登录会话的 POST /v1/auth/pairing-codes，离线 CLI 铸码必须先停服务再重启。
- 仓根 .env 会被 Bun 自动加载并污染测试。生产密钥放 .env.prod，所有 Compose 命令使用 docker compose --env-file .env.prod。
