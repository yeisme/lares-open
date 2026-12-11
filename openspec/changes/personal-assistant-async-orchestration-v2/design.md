# 设计：异步编排迁移与恢复

## 1. 当前与目标架构

```mermaid
flowchart LR
  C[HTTP / CLI / MCP] --> A[Admission Contract]
  A --> T[(PostgreSQL Runtime Transaction)]
  T --> R[assistant_runs]
  T --> Q[queue_items]
  T --> O[outbox_effects]
  T --> E[events + projection_versions]
  O --> W[Leased Worker]
  W --> X[Herdr + ACP / Worktree]
  X --> S[Settle or Unknown]
  S --> T
  E --> P[Snapshot / ETag / SSE / Poll]
  P --> C
```

当前实现阶段：memory Store + JSONB snapshot 仍承载主要控制面；`RuntimeRepository` 已提供 `assistant_runs`、queue claim、event、projection、outbox lease 的 foundation，但尚未接入 `ControlPlane` canonical write path。下一阶段必须以单一 runtime repository transaction 逐步替换 async Run path，而不是长期双写。

## 2. 状态与恢复矩阵

| 对象 | 状态 | 自动重试 | reconcile | 人工介入 |
|---|---|---:|---:|---:|
| ProductRun | accepted/queued | 可 claim | 否 | 否 |
| ProductRun | running | 不因观测断开重派 | 可查询外部事实 | unknown 时需要 |
| ProductRun | unknown/reconcile_required | 否 | 是 | 结果不明时是 |
| OutboxEffect | pending | 按 retry policy | 否 | 否 |
| OutboxEffect | claimed/executing | safe retry 需 fencing | uncertain 只 reconcile | 是 |
| InteractionLane | active | 否 | 依赖 turn 结果 | unknown 时是 |
| Herdr pane | observability_disconnected | 否 | 是 | lost 时是 |
| WorktreeLease | active | 否 | 读取 Git 事实 | dirty/unmerged 时是 |
| Checkpoint | captured | 否 | 可验证 ref | restore 需要 confirm_digest |
| Approval | pending | 否 | 重新读取状态 | 决策必须 owner |

`unknown` 永远不等于 `failed`，也不授权新 key 自动重派。只有 reconcile 或明确人工恢复合同确认未生效后，才允许受控重提。

## 3. 权威矩阵

| 能力 | Personal Assistant 控制面 | Herdr/Gateway | 反向同步 |
|---|---|---|---|
| Run 状态、Goal、Approval、Receipt | canonical owner | 不拥有 | 读取外部事实后投影 |
| Herdr terminal/pane 状态 | 安全 projection | terminal runtime owner | status/turn/labels/missed |
| Bot/Team Chat message | 控制面 transcript owner | Gateway/Runtime 只提供执行结果 | reply/delivery/unknown |
| stop/steer command | 控制面 command receipt | 执行外部 effect | 回报 completed/unknown |
| Worktree/Checkpoint | 控制面 lease/checkpoint owner | Git 是物理事实 | dirty/ahead/lost 只读回报 |
| Event/Projection version | 控制面事件投影 | 外部事件是输入 | 去重、排序、missed 恢复 |

客户端不持有领域状态、凭据、Provider adapter 或 canonical persistence。

## 4. Outbox 与 lease

每个 effect 具有 `retry_policy`、`lease_token`、`lease_until`、`heartbeat_at`。claim、heartbeat、settle 必须检查 token；旧 worker 不能结算新 attempt。`herdr_spawn`、ACP session start/cancel、外部 send、Worktree 外部写入默认为 uncertain-no-replay；纯数据库 projection 可以 safe-retry。进程退出时 pending safe effect 可保留，executing uncertain effect 转 unknown/reconcile。

Receipt、Run/queue、Outbox、Event、projection version 的最终目标是在一个 PostgreSQL transaction 中提交；外部 I/O 不在事务内执行。

## 5. 迁移、回滚与启动恢复

迁移顺序：

1. additive schema/migration 与 checksum；
2. canonical runtime repository contract；
3. async Run admission/claim/settle 接线；
4. event/projection cursor 接线；
5. legacy JSONB 降级为兼容 projection；
6. 其余 Goal/Bot/Chat/Todo 聚合分阶段迁移。

旧 snapshot 只在目标关系表为空时幂等 backfill；冲突停止，不覆盖。启动顺序为 migrate → recover expired leases → hydrate canonical runtime → load legacy projection → start scheduler。关闭顺序为 stop admission → stop worker → drain safe effects → retire uncertain effects → flush compatibility projection → close DB。回滚保留数据库和旧 snapshot，不重新执行未知外部副作用。

## 6. 后续异步 API 合同

后续 HTTP/CLI/MCP 切片统一返回 `admission_status`、`run_ref`、`queue_state`、`receipt_ref`、`accepted_at`、`poll_url`、`events_url` 和 `retry_after_ms`；queued 新请求返回 202，replay 返回 200，异步执行结果通过 Run/Event/Reconcile 获取。当前代码尚未完整实现这些字段，不能由客户端自行推断为完成。

## 7. 验收边界

必须验证 admission transaction 回滚、原子 claim、fencing、重启恢复、unknown/reconcile、owner 隔离、ETag 单调递增、InteractionLane FIFO/unknown 阻塞、Herdr socket disconnect/reconcile、proxy identity 和 Worktree 单写入者。Hermes timeout/409/stop 不再是验收项，已砍范围见 `proposal.md` §「已砍范围」。所有验证使用项目既有命令和 integration evidence；明确不运行 race。

## 8. 自 `personal-assistant-control-plane-v1` 的任务迁移

`personal-assistant-control-plane-v1` 的 2.1–2.3 是跨 change 的残留，按下面口径迁入本 change，避免两处同时挂账。已砍的 Hermes 部分只在「已砍范围」留痕；owner 一律为单一仓 `agent/lares`；证据一律写 `temp/integration-test-runs/<run-id>/`，不得伪造 live。

| 原任务 | 当前状态 | owner / 依赖 | 证据或缺口 | 在本 change 的处置 |
| --- | --- | --- | --- | --- |
| cp 2.1 接入 Drizzle/PostgreSQL，保持同一 repository contract | 已完成 | `server/src/db/*` | `db/client.ts:4-6` 同一 Drizzle client 同时支持 postgres-js 与 PGlite；`schema/migrate/runtime-repository/queue-repository` 为同一 contract；`bun run db:check` exit 0 | 已在 cp change 勾选并记录证据，本 change 不再重复挂账 |
| cp 2.2 Hermes `/v1/runs` 与 API Session authority matrix | 已砍 | 无 Hermes owner/依赖 | 主人于 2026-11-19 决定不对接 Hermes；不再建立 `/v1/runs` client、409 映射或 live Hermes 依赖 | 转为 Herdr + ACP adapter；历史留痕见 `proposal.md` 与 §9 |
| cp 2.3 Gateway WebSocket attach 与 Canonical Bot Chat handoff | 已砍（Hermes 绑定部分） | Herdr + ACP 公共 projection | 原计划与 Hermes 执行链绑定，随同决定移除；本 change 不把 Gateway attach 作为 Hermes 交付门禁 | proxy identity / live SSE 等独立 Gateway 真需求仍按任务行保留 |

迁移口径说明：任务只迁一次；cp change 内已完成项保留勾选，未完成项在本 change 以 `INTEGRATION_PENDING` 记录缺失依赖，两个 change 不再各写一份不同的“未完成”说法。

## 9. 已砍范围

Hermes `/v1/runs`、Hermes timeout/409/stop/reconcile 与 Gateway WebSocket attach 不再属于本 change 的实现或验收范围：主人于 2026-11-19 决定不对接 Hermes，原计划的 Hermes 外部执行链随之移除。保留的真需求是 PostgreSQL restart recovery、worker/lease 恢复、Herdr socket disconnect/reconcile 与 proxy identity；替代执行器路径是已落地的 Herdr + ACP adapter。
