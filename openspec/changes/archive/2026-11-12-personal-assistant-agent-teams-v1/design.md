# 设计

## 能力

`GET /v1/capabilities` 增加：

```json
{ "features": { "agent_teams": true, "subagents": true },
  "limits": { "max_subagent_depth": 1, "max_team_members": 8 } }
```

## 实体 `assistant.agent_team.v1`

| 字段 | 说明 |
| --- | --- |
| `team_ref` / `owner_ref` / `revision` | 身份与乐观锁 |
| `display_name` / `purpose` | 展示 |
| `state` | `active \| paused \| archived` |
| `goal_ref?` | 默认服务的 Goal |
| `lead_bot_ref` | 必须是本 owner 的 Bot，且为 `role=lead` 成员 |
| `members[]` | `member_ref`、`kind: bot \| herdr_agent`、`role: lead \| member \| reviewer`、`joined_at` |
| `policy` | `max_concurrent_runs`、`approval_tier_ceiling (0..2)`、`budget_units`、`escalation: notify \| ask_approval` |
| `usage` | `active_runs`（快照时实时计算）、`budget_used` |

活跃 Run = `accepted | running | waiting_approval | unknown | reconcile_required`。`unknown` 也占用容量，防止盲重派。

## Run 可选字段

`team_ref?`、`parent_run_ref?`、`depth`（0 或 1）、`spawned_by?: control_plane | team_dispatch`。

## 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v1/agent-teams` | 列表 |
| POST | `/v1/agent-teams` | 新建（Idempotency-Key 可选，同键异载荷 409 `idempotency_conflict`） |
| GET / PATCH | `/v1/agent-teams/{ref}` | 读取 / 修改名称、用途、策略（If-Match 不符 409 `revision_conflict`） |
| POST | `/v1/agent-teams/{ref}/members` | 添加成员或改角色（成员不存在 404，超限 409 `team_member_limit`） |
| DELETE | `/v1/agent-teams/{ref}/members/{member_ref}` | 移除（不能移除 lead：409 `lead_required`） |
| POST | `/v1/agent-teams/{ref}/pause`、`/resume` | 暂停 / 恢复 |
| POST | `/v1/agent-teams/{ref}/dispatch` | 派发到 lead，创建 `team_ref` Run；**必须** Idempotency-Key |
| POST | `/v1/runs/{ref}/subagents` | 派生子 Run；**必须** Idempotency-Key |
| GET | `/v1/runs/{ref}/events` | 该 Run 及其子 Run 的事件 |

dispatch 拒绝顺序：暂停 409 `team_paused` → 审批 Tier 超上限 409 `approval_tier_exceeded` → 并发满 409 `team_capacity_exceeded` → 预算耗尽 409 `team_budget_exhausted`。同一 Idempotency-Key 重放返回原 Run（200），不再占用预算。

subagent 拒绝：父 Run 不活跃 409 `parent_run_not_active`；深度超限 409 `subagent_depth_exceeded`；父 Run 属于编队时同样受编队容量/暂停约束。

所有写路由在 writer / surface kill-switch 打开时返回 503 `writer_unavailable`。

## 事件

`team.created | updated | paused | resumed | member_added | member_removed | dispatched`（correlation：`team_ref`、`owner_ref`，dispatch 另含 `run_ref`、`goal_ref`）；`run.subagent_spawned`（aggregate=父 Run，data 含 `child_run_ref`）；`bot.state_changed`；`herdr.state_changed`（source `herdr`）。
