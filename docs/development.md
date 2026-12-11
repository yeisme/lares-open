status: draft
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# 开发指南

本地开发的常用命令与 API 验证示例。部署与演示见根目录 [README](../README.md)。

## 常用命令

~~~bash
bun install
bun run dev          # 监听地址与端口见 src/main.ts；用 HOST / PORT 覆盖
bun run typecheck
bun test
bun run check        # typecheck + test
~~~

环境变量要点：`PA_PERSISTENCE`（`memory` | `pglite` | `postgres`）、`DATABASE_URL`、`PA_AUTH_MODE`（`dev_owner` | `session` | `proxy`）、`HERMES_MODE=fake`、`WEB_DIST_DIR`（Web 静态产物目录）。生产模式（`NODE_ENV=production`）要求 `session` 或受信代理认证与持久化存储。

本地启动：

~~~bash
bun install
bun run dev
~~~

验证 Goal → Observation → Tick：

~~~bash
curl -sS -X POST http://127.0.0.1:8787/v1/goals \\
  -H 'X-User-Ref: alice' -H 'content-type: application/json' \\
  -d '{"title":"推进内测","success_criteria":"收到证据","check_every_minutes":0}'

curl -sS -X POST http://127.0.0.1:8787/v1/internal/tick \\
  -H 'X-User-Ref: alice'

curl -sS http://127.0.0.1:8787/v1/ui/snapshot \\
  -H 'X-User-Ref: alice'

curl -sS -X POST http://127.0.0.1:8787/v1/goals/<goal-ref>/complete \\
  -H 'X-User-Ref: alice' -H 'content-type: application/json' \\
  -d '{"summary":"owner receipt confirms completion","source_ref":"receipt_1"}'
~~~

数据库命令：`bun run db:migrate`、`bun run db:check`；空库演示数据只能显式执行 `bun run bootstrap`，且非空库会拒绝写入。正式服务启动前检查 `/healthz` 与 `/readyz`；`/readyz` 会分别报告 auth、persistence、scheduler 和 Hermes 阻塞原因。

## 资产上传（assistant.asset_upload.v1）

`POST /v1/artifacts` 接收原始文件字节（不是 multipart），用于用户上传 GLB 模型、图片、音频、视频和文本资产：

~~~bash
curl -sS -X POST http://127.0.0.1:8787/v1/artifacts \
  -H 'X-User-Ref: alice' -H 'Idempotency-Key: up-1' \
  -H 'Content-Type: model/gltf-binary' \
  -H "X-Artifact-Title: $(printf %s '我的角色' | jq -sRr @uri)" \
  --data-binary @robot.glb
~~~

- 只收白名单 MIME，并按魔数核对；GLB 必须是 glTF 2.0 单文件；上限 `limits.max_artifact_bytes`（8 MiB）。
- 上传成果一律 `private`；字节按 sha256 存进 `PA_BLOB_DIR`（默认 `temp/blobs/`，不入库）。
- Bot 外观可以用 `model_ref` 指向自己的 `model` 成果；发消息可带 `attachments`（≤12 个自己的成果 ref）。
- 合同详情见 `openspec/changes/personal-assistant-asset-upload-v1/design.md`。

示例模型由 `bun run scripts/gen-model-fixtures.ts` 生成。`scripts/gen-media-fixtures.ts` 会从头重建 `fixtures/media/catalog.json`，重跑它之后必须再跑一次 `gen-model-fixtures.ts`。


## 导入 API

`POST /v1/import/preview` 与 `POST /v1/import/apply` 见 `openspec/changes/personal-assistant-public-face-v1/`。

## 通知通道与飞书出站环境变量

多通道通知服务优先读取对应用户在 `channel_settings` 中保存的设置；当设置未填写时，进程级环境变量按 **`LARES_FEISHU_*` → `PA_FEISHU_*` → `FEISHU_*`** 顺序回退读取（严禁在仓库或日志中写入真实密钥值）：

- `LARES_FEISHU_APP_ID`（回退 `PA_FEISHU_APP_ID`）：飞书自建应用 App ID（`bot_identity` 出站必填）。
- `LARES_FEISHU_APP_SECRET`（回退 `PA_FEISHU_APP_SECRET`）：飞书自建应用 App Secret，用于换取 `tenant_access_token`（只读不回显，API 仅返回脱敏提示）。
- `LARES_FEISHU_USER_ACCESS_TOKEN`（回退 `PA_FEISHU_USER_ACCESS_TOKEN`）：飞书用户身份令牌（`user_identity`，用于 `createTask` / `createCalendarEvent` 等个人写操作）。
- `LARES_FEISHU_CHAT_ID`（回退 `PA_FEISHU_CHAT_ID`）：默认通知目标 ID（支持 `chat_id`、`ou_*`、`on_*` 或邮箱，发送时自动推断 `receive_id_type`）。
- `LARES_FEISHU_BASE_URL`（回退 `PA_FEISHU_BASE_URL`）：飞书 OpenAPI 根地址，默认 `https://open.feishu.cn`。
- `LARES_FEISHU_ALLOW_LOOPBACK`：设为 `1` 时，允许在非生产环境（`NODE_ENV !== 'production'`）将飞书 `base_url` 指向回环地址用于本地联调；生产环境强制拒绝。
- `LARES_CHANNEL_ALLOW_PRIVATE_EGRESS`：设为 `1` 时，允许通道设置的飞书 `base_url` 与 Webhook `url` 指向私网或回环地址（仅用于本地联调；默认关闭以执行 SSRF 阻断）。

契约与设计详情见 `openspec/changes/lares-steward-reach-v1/`。
