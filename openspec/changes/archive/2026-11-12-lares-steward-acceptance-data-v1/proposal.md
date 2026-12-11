# Lares 管家 7 天验收数据 v1

## 目标

为客户端 7 天验收面板提供权威数据：`GET /v1/steward/acceptance?days=7`，晨报 `delivered` 事实，Tier 2 编辑意图的前后对比。

## 边界

- 只改本仓后端；未知一律 `null`，不当 0。
- `unapproved_external_writes` 的唯一已审计来源是 ActionIntent（Tier>=2 且已进入执行态、却没有 `approved_at`）。连接器直发与 Chrome 中继目前没有审计记录，不计入；审计覆盖起点（Store 启动日，意图仅在内存）之前的日期返回 `null`。
- 晨报 `delivered` 仅在实际发进 Bot 会话时为 true，channels 目前只有 `chat`（管家没有独立推送通道）；旧晨报按 `message_ref` 推导。
- `preview_before/after` 只在提交方给出 `payload.previous_text` 与 `proposed_text` 时填充（仅 Tier 2），摘要里的 digest 绑定这两段文本；不推测。
