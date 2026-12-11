status: frozen
owner: agent/lares
updated: 2026-11-20
openspec: openspec/changes/lares-agent-team-ux-v1

# Workbench API v1

本页与 `temp/atelier-proto/WORKBENCH-API.md` 同步。接口只读，前缀为 `/api/v1/workbench/`，`?mode=mock` 仅显式启用 `seedWorkbenchStore` 演示数据。未请求 mock 时不静默回退假数据。所有未知值使用 `null`，不把未知转成 `0`。

## Snapshot

`GET /api/v1/workbench/snapshot` 返回 `generated_at`、`queues`、`agents`、`artifacts` 和 `telemetry`。`queues` 包含 `bots`、`teams`、`quests`、`tasks` 四列。Agent 行保留 `ref`、`name`、`seq`、`state`、`elapsed_ms`、`tokens`、`parent_ref`、`pane_ref` 和 `last_event_at`。未知 token 和 telemetry 数据保持 `null`。

## 纸带事件

`GET /api/v1/workbench/events?since=<seq>&limit=<n>` 从已有控制面事件序列读取原始事件投影。`limit` 默认 200，最大 1000。响应包含 `events` 与 `next_seq`，超过 limit 时带 `truncated: true`。`GET /api/v1/workbench/events/:id` 只返回已存在的真实事件，额外带 `raw`，不存在返回 404。

事件行字段为 `id`、`seq`、`t`、`agent_ref`、`kind`、`tool`、`dur_ms`、`ok`、`files`、`first_line`。缺失字段为 `null`。

## SSE

`GET /api/v1/workbench/stream` 返回 `text/event-stream`。服务端以 20Hz 合并事件，单帧最多 200 条，背压时丢旧保新并在 batch 数据中增加 `dropped`。每 15 秒发送 `event: ping`。客户端使用 `Last-Event-ID` 续传。游标找不到时发送 `event: reset`，客户端重新拉取 snapshot。

批量格式如下：

```text
id: 124
event: batch
data: {"seq":124,"events":[...],"dropped":0}
```

SSE 只消费既有 `Store.events`。事件详情和 snapshot 摘要不互相伪造，溯源必须通过事件 ID 查询真实事件。
