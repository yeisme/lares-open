# Lares Routines Orchestration v1

## Why

「工作」组只有只读观测的「工坊」，没有让 agent 按时 / 按事件自己开工、并让团队按剧本逐阶段协作的面：

- 调度只有 `ResidentService.tick` 的固定间隔，没有 cron / 定时点 / 一次性触发。
- `server/src/proactive/trigger-scheduler.ts` 触发后只生成随机 `runId`，不调用 `control.startRun`，是桩。
- `dispatchToTeam` 只启动 lead bot；`team-playbooks.ts` 是静态数据，没有代码推进阶段；`spawnSubagent` 要求父 run active，无法在上一阶段结束后接力。

## What Changes

- 新增能力 `routines`：cron / once / webhook / event 触发的例行任务，幂等 slot、重叠 / 错过 / 每小时上限策略、历史与立即运行。
- 新增能力 `staged-playbook-runs`：`dispatchToTeam` 的 `staged` 模式，按剧本阶段推进、交接包、人工闸门、显式重试与对账。
- 新增能力 `attention-inbox`：收件箱新增 `stage_gate`、`check_failed`、`budget` 三类与新增归属字段。
- 新增能力 `run-budgets`：按 bot / team 的运行次数为主的预算，80% 提醒、100% 暂停自动化。
- 新增能力 `bot-team-setup`：Bot 模板与「从剧本创建团队」。
- 增量 `agent-team-orchestration`：编排页显示阶段进度（见 `specs/agent-team-orchestration/spec.md`）。
- 契约：`packages/contracts/src/routines.ts`（P0 已冻结）、能力位 `routines_v1`、`staged_playbook_v1`、`run_budgets_v1`，总闸 `LARES_ROUTINES_ENABLED=false`。

接口（列表统一 `{ items, total }`，与 `/v1/inbox` 信封一致）：`/v1/routines*`、`/v1/agent-teams/:ref/staged-runs`、`/v1/staged-runs/:ref*`、`/v1/budgets/:kind/:ref*`、`/v1/agent-teams/from-playbook`、`/v1/bot-templates`。完整清单见 `ROUTINE_API`。新数据只走新接口，不改 `/v1/bots`、`/v1/agent-teams` 的投影形状。

## Proactive 委托说明

Routines 是唯一会启动 Run 的系统。Proactive 保留为治理评估器（风险、静默时段、意图契约），**proactive 永不自己启动 Run**；`lares-proactive-agent-v1` 中未完成的「真实触发源」任务改为委托 `RoutineService.fire`。本 change 不修改 proactive 代码，也不改该 change 的文件，仅在此登记委托关系。

## Resident 共存

`ResidentConfig` 与 `ResidentService.tick` 不动。列表把每个 `bot.resident` 投影为只读虚拟例行任务（`source: 'resident'`）；在 Bot 上保存 cron 日程时同一次调用里创建真实 routine 并把 `resident.enabled` 置 false，避免双触发。

## Dependencies

既有规格 / 契约：`agent-team-orchestration`、`lares-proactive-agent-v1`、`recovery-idempotency`、`approval-hardening`；`AgentTeamItem`、`InboxItem`（`@pa/api-client` `inbox-api.ts`）。

## Non-goals

- 不做 RRULE、不做「打断」重叠策略（会取消进行中的工作）。
- 不迁移 Bot / Team 出 `assistant_state` 快照，只为新数据建表。
- 不写 `CompletionEvidence`：`session_ended` 不等于目标完成。
- 不恢复独立 Auctra GUI / Workbench / scaena-studio。

## Owner and boundary

Owner 是 `agent/lares`（`server/` 控制面、`packages/contracts`、`packages/api-client`、`apps/web`）。
