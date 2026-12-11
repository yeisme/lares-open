# Herdr Core 全量生态集成、T3 Code 编排模式与双层 Worktree 架构

## 目标

完善 `agent/personal-assistant` 控制面后端设计，深度融合 **Herdr Core (`hc` / `OSC 7501` / Templates)** 驱动的 Subagent 与 Agent Team 编排，吸收 **T3 Code** 与 **Herdr-T3** 的核心架构优势（Outbox 事务意图分离、Inbox Attention Triage `Settle/Snooze`、Subagent 内联审批与拒绝转向反馈、Turn vs. Settlement 分离），并落地产品级与工程级双层 Git Worktree 隔离及无污染 Checkpoint 机制。

## 边界

- **本项目拥有（owner = `agent/personal-assistant`）**：
  - `rt_herdr_core` 运行时驱动、Herdr Template 目录投影、父子终端委托树（`--parent`）、运行中 `steer` 与 `wait`、`OSC 7501` 状态与 `events.subscribe` 桥接；
  - `assistant.worktree_lease.v1` 单写入者 Worktree 租约（`one writer per worktree`）、`~/.herdr/worktrees/<repo>/<branch>` 路径兼容、基于隐藏 Git Ref（`refs/pa/checkpoints/<run_ref>/<seq>`）的无污染 `assistant.checkpoint.v1` 快照与 Turn Diff 归因；
  - T3 / Herdr-T3 风格的 `AttentionState`（`needs_you`、`settle`、`snooze`）权威状态机及与 `hc label settled=<ms>:<turn>` / `snoozed=<ms>` 的双向同步；
  - Subagent 审批冒泡与带 `feedback` 的拒绝转向（Decline-with-feedback）；
  - `assistant_command_receipts`、`assistant_outbox_effects` 与 `assistant_worktree_leases` Drizzle/PostgreSQL 持久化。
- **不改变的核心铁律**：
  - Goal 完成只认显式 `CompletionEvidence`；任何 Herdr 终端 `done`、Subagent `settled` 或 Worktree Checkpoint 完成均不自动把 Goal 置为 `completed`；
  - Herdr Socket 断开或不可达只标记 `observability_disconnected`，不将正在运行的 `ProductRun` 误判为 `failed`，也不触发盲目重派；进程在 `settled` 前丢失置为 `unknown`，只允许 `reconcile`；
  - 客户端、HTTP 请求体不得传入任意 `executable`、`argv`、`cwd` 或环境变量；不落盘 Provider 凭据、原始提示词或完整推理链。

## 兼容性

纯增量扩展（Expand-Only）：
- `GET /v1/capabilities` 新增 `features.herdr_core`、`features.worktrees`、`features.checkpoints`、`features.attention_triage` 与 `limits.max_concurrent_worktrees`；`limits.max_subagent_depth` 保留默认 `1`（可通过 `PA_MAX_SUBAGENT_DEPTH` 配置提升至 `2`），并在 `spawnSubagent` 支持 `max_depth` 策略。
- `Run`、`HerdrAgentProjection`、`AgentTeamMember`、`Approval` 新增可选字段；`ui_snapshot` 新增 `worktrees[]`、`checkpoints_recent[]`、`inbox_triage[]`。
- 旧客户端忽略未知可选字段与新路由即可无缝继续工作。

## Rollback

在 `GET /v1/capabilities` 中关闭 `features.herdr_core`、`features.worktrees`、`features.checkpoints`、`features.attention_triage` 即可使客户端 fail-closed 隐藏新入口；新增 Drizzle 表与可选字段不影响既有 `assistant_state` 快照读写。
