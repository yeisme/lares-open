# 设计：assistant.asset_upload.v1

## 能力

```json
{ "features": { "artifact_upload": true, "chat_attachments": true, "bot_model_asset": true },
  "limits": { "max_artifact_bytes": 8388608, "max_message_attachments": 12 } }
```

## `POST /v1/artifacts`

| 项 | 说明 |
| --- | --- |
| 请求体 | 原始文件字节（不是 multipart） |
| `Content-Type` | 必须在白名单内，否则 415 `unsupported_media_type` |
| `X-Artifact-Title` | 可选，`encodeURIComponent` 编码；去掉控制字符后截断；缺省为「上传的<类型词>」 |
| `Idempotency-Key` | 必填，缺失 400 `idempotency_key_required`；同 key 同摘要重放返回 200 `replayed: true`；同 key 不同内容 409 `idempotency_conflict` |
| 响应 | `{ artifact: assistant.artifact.v1, replayed }`，首次 201 |

白名单与类型：

| MIME | kind |
| --- | --- |
| `model/gltf-binary` | `model` |
| `image/png` `image/jpeg` `image/webp` `image/gif` | `image` |
| `audio/mpeg` `audio/wav` `audio/ogg` | `audio` |
| `video/mp4` `video/webm` | `video` |
| `text/markdown` | `markdown` |
| `text/plain` | `document` |
| `text/csv` | `table` |

错误：空体 400 `invalid_argument`；超过 `max_artifact_bytes` 413 `artifact_too_large`（先看 `Content-Length`，再看实际字节）；魔数与声明不符 415 `content_mismatch`。GLB 必须是 `glTF` 头、版本 2、长度字段等于文件大小、首块为 JSON。文本必须是 UTF-8 且不含 NUL。

写入：字节以 sha256 命名存进 `PA_BLOB_DIR`（默认 `temp/blobs/`，已 gitignore），元数据进 Store（随持久化快照保存）；`sensitivity = private`；产生 `artifact.created` 事件。

## 外观增量（`assistant.bot_appearance.v1`）

- `model_ref?`：`^art_[A-Za-z0-9_-]{1,64}$`；PATCH 时 `artifacts.require(owner, ref)`，不存在或跨用户 404，非 `model` 400。
- `model_rig?`：关节（`root/hips/torso/head/arm_l/arm_r/forearm_l/forearm_r/leg_l/leg_r`）→ 骨骼名（1–64 字符）；没有 `model_ref` 时 400。
- 绑定值 `clip:<name>`（≤64 字符）：只在有 `model_ref` 时接受，否则 400。

## 发消息增量

`POST /v1/bot-chats/{ref}/messages` 与团队消息路由的请求体增加 `attachments?: string[]`：

- 非数组 400；去重后超过 `max_message_attachments` 400；任一 ref 不是自己的成果 404；
- 幂等摘要 = body + `\0` + 去重后的 refs；
- 用户消息带 `attachments`；fake 回复引用第一份附件的标题。
