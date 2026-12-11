# Lares Hiring, Org Governance & BYOA v1

## Why

Lares 已具备 Bot 模板、Team 编排、Routines 例行调度与预算上限，但面向「独立开发者 / 超级个体（One-Person Company）」定位仍缺少完整的**组织与招聘闭环**：

- 创建 Bot 目前停留在参数配置，缺少「写岗位说明书（JD）→ 沙箱面试试跑（Trial Run）→ 看成本与交付样题 → 正式录用并挂接预算」的低风险雇佣流程。
- `Bot` 与 `Team` 之间缺少显式静态汇报线（`manager_bot_ref`）与组织架构图（Org Chart），也没有内置的「Chief of Staff 总管 Agent」将模糊目标拆解为可审批的意图契约与例行排班。
- 独立开发者往往已在使用 Claude Code、Codex、OpenClaw、Hermes 或本地 Ollama；如果必须把执行循环全部重写进 Lares，迁移门槛过高。需要标准化的 **BYOA（Bring Your Own Agent）** 外部员工适配器，让外部运行时作为员工受控接入 Lares 的预算、审批与审计控制面。

## What Changes

- 新增能力 `agent-hiring`：岗位模板（JD）、候选人创建（幂等）、只读/沙箱面试试跑（带耗时与成本回执）、正式录用/调岗/休眠/解雇生命周期，以及员工绩效 ROI 只读投影。
- 新增能力 `org-chart-governance`：静态汇报线 `manager_bot_ref`（三态与环检测）、Org Chart 树投影、Chief of Staff 目标拆解为《意图契约》并提交董事会审批后落盘 Routine/Playbook。
- 新增能力 `byoa-adapters`：标准化外部员工适配器协议（Claude Code / Codex / OpenClaw / Hermes / Ollama / 自定义 stdio），统一心跳上报、取消透传、预算熔断与 Fail-Closed 隔离边界。
- 契约与能力位：`packages/contracts/src/hiring.ts`，能力位 `hiring_org_v1`、`byoa_adapters_v1`，总闸 `LARES_HIRING_ORG_ENABLED=false`（验收通过后在桌面默认开启）。

接口（列表统一 `{ items, total }` 信封，不破坏既有 `/v1/bots` 与 `/v1/agent-teams` 投影形状）：
- `/v1/hiring/roles`（内置与社区岗位 JD 模板）
- `/v1/hiring/candidates`、`/v1/hiring/candidates/:ref/trial`、`/v1/hiring/candidates/:ref/hire`
- `/v1/org/chart`、`/v1/org/bots/:ref/reporting`、`/v1/org/bots/:ref/performance`
- `/v1/org/chief-of-staff/plan`（目标拆解为待审意图契约）
- `/v1/byoa/adapters`、`/v1/byoa/adapters/:ref/probe`

## Dependencies

既有规格与契约：`lares-routines-orchestration-v1`、`lares-proactive-agent-v1`、`lares-executor-adapters-v1`、`lares-agent-team-ux-v1`、`recovery-idempotency`。

## Non-goals

- 不新增第二套调度队列或绕过 `RoutineService` 的定时触发器；Chief of Staff 拆解出的周期任务一律写入 `RoutineService`。
- 不修改既有 `RunKernel` 的 `unknown -> reconciling` 语义；BYOA 外部员工失联一律进入 `unknown` 对账，不自动重跑。
- 不在主侧栏新增第七个一级导航项；Hiring Studio 挂在 `Bots` 下，Org Chart 挂在 `Teams` 下，董事会审批继续汇总在 `今天 (dispatch)`。

## Owner and boundary

Owner 是 `agent/lares`（`packages/contracts`、`server/src/hiring`、`server/src/runtime`、`packages/api-client`、`apps/web`）。
