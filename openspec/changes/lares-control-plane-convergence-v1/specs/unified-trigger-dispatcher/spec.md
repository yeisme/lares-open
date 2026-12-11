## ADDED Requirements

### Requirement: TriggerDispatcher SHALL unify all four scheduling and event loops with four trigger sources
控制面 SHALL 将 `server/src/runtime/scheduler.ts`、`server/src/routines/`、`server/src/events/` 与 `server/src/proactive/trigger-scheduler.ts` 收敛为单一持久化 `TriggerDispatcher`，支持 `cron`（IANA/DST）、`once`、HMAC `webhook` 与 `domain_event` 四类触发源，并在原入口保留向后兼容门面。

#### Scenario: Cron trigger honors IANA timezone across DST transition
- **WHEN** 一条 `cron` 触发规则配置在支持夏令时（DST）的 IANA 时区中跨越跳变窗口
- **THEN** `TriggerDispatcher` SHALL 基于 IANA 时区日历精确计算 `next_fire_at`，SHALL NOT 使用固定 UTC 偏移硬编码导致漏触发或双倍触发

#### Scenario: Legacy routine and scheduler callers remain compatible via facades
- **WHEN** 次级服务端模块调用 `routinesFor(control)`、`budgetsFor(control)`、`stagedFor(control)`、`agentEventsFor(control)` 或 `startScheduler(control, owner)`
- **THEN** 兼容门面 SHALL 透明委托至统一的 `TriggerDispatcher` 实例并保持原有类型签名与幂等行为

### Requirement: TriggerDispatcher SHALL enforce bucket idempotency, Quiet Hours, Zero-LLM no_agent mode, and DLQ reconciliation
`TriggerDispatcher` SHALL 使用 `${trigger_ref}:${bucket_iso}` 幂等去重、评估 `QuietHours`（`drop`、`queue_until_end`、`urgent_hard_stop_only`）、支持 Zero-LLM `no_agent` 确定性探针模式，并在 `DeadLetterQueue` 中拦截未对账条目的盲重放。

#### Scenario: Zero-LLM no_agent probe runs without LLM tokens on healthy check
- **WHEN** 一条配置为 `execution_mode: 'no_agent'` 的巡检规则到期触发且确定性探针返回正常
- **THEN** `TriggerDispatcher` SHALL 完成探针执行与审计记录并消耗 0 个 LLM Token
- **AND** SHALL NOT 创建或派生任何 LLM `Run`

#### Scenario: Same bucket idempotency key deduplicates concurrent triggers
- **WHEN** 同一 `trigger_ref` 在同一时间桶 `${bucket_iso}` 内被重复投递或并发扫描命中
- **THEN** `TriggerDispatcher` SHALL 识别相同 `idempotency_key` 并返回 `decision: 'deduped'`，禁止重复派发

#### Scenario: DLQ replay blocks reconcile_required entries with 409
- **WHEN** 某条 `DeadLetterEntry` 因超时或 5xx 处于 `status: 'reconcile_required'` 时调用 `POST /v1/events/dlq/:dlqId/replay`
- **THEN** `DeadLetterQueue.replay` SHALL 拒绝重放并返回 `409 reconcile_required`，直至外部副作用完成对账

### Requirement: AutomationPage SHALL use typed Automation Transport without bare fetch calls
前端 SHALL 在 `@pa/api-client` 新增 `AutomationTransport`（`packages/api-client/src/automation-api.ts [NEW]`，返回 `TransportResult<T>`），迁出 `apps/web/src/pages/automation/automation-types.ts:665-922` 的全部 12 处裸 `fetch()`，并将有效领域卡片收敛至 `/agents?view=automation`。

#### Scenario: AutomationPage performs zero bare fetch calls
- **WHEN** 用户在 `/agents?view=automation` 执行触发器管理、dry-run、DLQ 重放、checkpoint resume/fork 或 guard override
- **THEN** 所有请求 SHALL 通过 `@pa/api-client` `AutomationTransport` 发出并返回 `TransportResult<T>`
- **AND** `apps/web/src/pages/automation/automation-types.ts` 中 SHALL 不再存在任何裸 `fetch(` 调用

### Requirement: Dead proactive components directory SHALL be removed and unit/E2E tests migrated
未挂载路由的 `apps/web/src/features/proactive/components/`（24 文件）MUST 被物理删除，且直接引用该目录的 5 个单元测试与 `apps/web/tests/e2e/proactive-governance.spec.ts` MUST 同步更新为面向 `/inbox` 与 `/agents?view=automation`。

#### Scenario: Dead proactive/components directory is removed cleanly
- **WHEN** `W16-2b` 合入后在仓库检索 `apps/web/src/features/proactive/components`
- **THEN** 该目录及其 24 个文件 SHALL 不再存在，且 `bun run verify` 下 5 个 `proactive-*.test.tsx` 与 `proactive-governance.spec.ts` SHALL 通过
