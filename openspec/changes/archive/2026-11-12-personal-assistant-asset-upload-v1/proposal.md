## Why

客户端要能上传 Blender 导出的 GLB、图片、音频、文档等资产，把模型绑到 Bot 外观，并在会话里引用资产（见根级 `openspec/changes/personal-assistant-asset-upload-v1/`）。控制面目前只有只读成果路由，发消息只收 `body`。

## What Changes

- `src/artifacts.ts`：`upload()`，MIME 白名单 + 魔数嗅探（`sniff`）+ 大小上限；字节按 sha256 写入 blob 目录（`PA_BLOB_DIR`，默认 `temp/blobs/`）；按内容生成预览元数据（PNG/GIF 尺寸、文本摘录、CSV 行数）；新增类型 `model`。
- `src/core.ts`：`POST /v1/artifacts`（原始字节、`X-Artifact-Title`、Idempotency-Key，201/200）；读请求体前按 `Content-Length` 拒绝超限；发消息接受 `attachments`；fake 回复引用附件；能力声明。
- `src/appearance.ts`：`model_ref`、`model_rig`、`clip:<name>` 绑定；PATCH 时校验归属与类型。
- 示例模型 `scripts/gen-model-fixtures.ts` → `fixtures/media/bot-blocky.glb`、`prop-plant.glb`；种子 Bot `bot_external_cli_guard` 使用方块机器人模型。

## Impact

- 新路由与可选字段；老客户端不受影响。
- 上传成果一律 `private`，锁定时内容路由 423。
- 只写本地数据目录，无外部写入。
