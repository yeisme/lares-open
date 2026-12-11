## Why

客户端「Agent 基地」需要看见 Run 的工作步骤与产出的多媒体成果。控制面目前没有步骤或成果模型（见根级 `openspec/changes/personal-assistant-run-artifacts-v1/`）。

## What Changes

- 新增 `src/artifacts.ts`：步骤与成果存储、fake 模式脚本步骤、真实模式合成步骤、成果内容读取（Range）。
- 新增路由 `GET /v1/runs/{ref}/steps`、`GET /v1/artifacts`、`GET /v1/artifacts/{ref}`、`GET /v1/artifacts/{ref}/content`。
- 快照增加 `artifacts_recent[]`，Run 投影增加 `step_summary`，会话消息可带 `attachments`。
- 媒体夹具 `fixtures/media/`（由 `scripts/gen-media-fixtures.ts` 用 ffmpeg 生成并入库）。

## Impact

- 全部为可选字段与新路由；旧客户端不受影响。
- fake 模式下 Run 脚本结束时状态变为 `completed`（「本次结束」），不改写 Goal。
