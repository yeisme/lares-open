# 设计：内网持久化与恢复闭环

```mermaid
flowchart LR
  Proxy[反向代理身份] --> API[Personal Assistant HTTP]
  API --> CP[ControlPlane]
  CP --> Store[Memory/Postgres Store]
  Store --> DB[(PostgreSQL assistant_state)]
  CP --> Hermes[Hermes Runs Adapter]
  Scheduler[内置 Scheduler] --> CP
  Hermes --> Reconcile[对账]
  CP --> Snapshot[Snapshot + SSE]
  Snapshot --> Web[client/personal-assistant]
```

## 数据边界

Postgres 首阶段将控制面状态以单用户 `assistant_state` JSONB 快照持久化，保留稳定的 owner/ref/revision/event/idempotency 语义；Provider credential、raw payload、完整 prompt、Hermes 私有状态和 Herdr socket 不进入快照。该方案是内网单实例 MVP 的最小持久化实现，后续高并发再拆分聚合表。

## 认证

`PA_AUTH_MODE=proxy` 时只接受代理清理并注入的 `X-Authenticated-User`；客户端自带 `X-User-Ref` 被忽略。`dev_owner` 只在非 production 测试/开发使用。production 缺失代理身份配置会阻断 readiness。

## 恢复

启动时执行迁移并读取快照；每个领域事件和聊天消息触发异步快照写入，关机时等待 pending 写入。Scheduler 使用进程内单实例 guard，周期执行 tick 与 reconcile；unknown 只对账，不自动重提副作用。

## Hermes

真实 HTTP adapter 默认使用 `/v1/runs`；fake 只在测试或显式 `HERMES_MODE=fake` 使用。网络中断和不完整响应保留 `unknown/reconcile_required`，不会伪造成功。Run 完成不改变 Goal 完成状态。
