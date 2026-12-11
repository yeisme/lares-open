# lares-ecosystem-jobs Specification

## Purpose
Define the behavioral contract and invariants for lares ecosystem jobs in Lares, covering Sonora read SHALL be represented as an owner-scoped ecosystem job; Ecosystem job actions SHALL reuse media semantics and make unknown reconcile-only; Job idempotency SHALL be scoped by owner and replay SHALL not execute twice; Job records, calls and events SHALL be invisible across owners.
## Requirements
### Requirement: Sonora read SHALL be represented as an owner-scoped ecosystem job
系统 SHALL 为 Sonora 音频纵切提供 `assistant.ecosystem_job.v1` job 资源，首片只接受 `delegator: "sonora"` 与 `kind: "read"`，并 SHALL 通过既有 `EcosystemDelegatorHub.delegateSonora()` 执行，不允许客户端提交 CLI argv。job SHALL 暴露稳定的 `job_ref`、`status`、`revision`、`reconcile_required`、`created_at`、`updated_at` 以及允许的 `artifact_ref`、`receipt_ref`、`call_ref` 投影字段。

#### Scenario: Sonora read 创建并完成一个 job
- **WHEN** 已就绪的 owner 以 `Idempotency-Key` 调用 `POST /v1/ecosystem/jobs`，请求为 `delegator: "sonora"`、`kind: "read"` 及合法的 `params`
- **THEN** 服务 SHALL 创建 owner-scoped job，调用 `delegateSonora(owner, { kind: "read", params })`，并通过 `ecosystem.job.updated` 推送 `queued`/`running` 与最终 `succeeded` 或 `failed` 状态
- **AND** 返回的 job SHALL 不包含客户端可执行的 argv 注入字段

#### Scenario: action kind 在 Sonora read 纵切中被拒绝
- **WHEN** 客户端提交 `kind: "action"` 或伪造 Tier 2 确认字段以绕过 read-only 入口
- **THEN** HTTP API SHALL 返回 `400 invalid_argument` 或既有规范定义的 Tier 2 门禁错误
- **AND** 服务 SHALL 不启动 Sonora CLI、不创建可执行 job、也不把 action 静默降级为 read

### Requirement: Ecosystem job actions SHALL reuse media semantics and make unknown reconcile-only
共享契约 SHALL 提供 `ecosystemJobAllowedActions()`，其语义 SHALL 与 `mediaJobAllowedActions()` 对齐：当 `status === "unknown"` 或 `reconcile_required === true` 时仅允许 `canReconcile: true`，且 SHALL 为 `canResubmit: false`；本片其它状态不提供 resubmit。服务端与前端 SHALL 同时执行该动作策略，unknown SHALL 只能通过单步 reconcile 结算，不得自动或盲目重发 Sonora。

#### Scenario: unknown 只允许对账而不得重发
- **WHEN** Sonora 执行超时或传输结果不确定，job 返回 `status: "unknown"`、`reconcile_required: true` 与 `call_ref`
- **THEN** `ecosystemJobAllowedActions(job)` SHALL 返回 `canReconcile: true` 且 `canResubmit: false`
- **AND** 前端 SHALL 只显示「对账核实（不重发）」操作，HTTP SHALL 只接受 `POST /v1/ecosystem/jobs/:ref/reconcile`
- **AND** 对账 SHALL 只更新本机 owner-scoped call record 并返回当前结论，不得再次执行 Sonora CLI；现有 `EcosystemDelegatorHub` 的 call record 表对所有 delegator 共用，但对外方法名（`gatewayCallStatus`/`reconcileGatewayCall`）只表达 gateway 语义，本片 SHALL 泛化为 delegator 无关的入口或新增等价方法，禁止把 Sonora 的 `call_ref` 交给名称误导的 gateway 专用方法处理

#### Scenario: 对账仍未得到结论时保持 unknown
- **WHEN** 对账发现上游仍在运行或没有可靠终态
- **THEN** job SHALL 继续保持 `status: "unknown"` 与 `reconcile_required: true`
- **AND** 服务 SHALL 不退款、不创建第二个 job、不暴露 resubmit 按钮

### Requirement: Job idempotency SHALL be scoped by owner and replay SHALL not execute twice
提交接口 SHALL 要求 `Idempotency-Key`，幂等作用域 SHALL 为 `${owner}:ecosystem_job:${idempotency_key}`。相同 owner、相同 key 且 payload digest 相同的请求 SHALL 返回原 job 并不得再次调用 Sonora；相同 key 但 payload 不同 SHALL 返回 `409 idempotency_conflict`。并发相同 key 的提交 SHALL 至多启动一次外部 CLI 执行。

#### Scenario: 幂等重放不重复执行
- **WHEN** owner A 使用同一 `Idempotency-Key` 和相同 Sonora read payload 提交两次，包括第一次结果为 `unknown` 的情况
- **THEN** 两次响应 SHALL 指向同一个 `job_ref`，第二次 SHALL 标记为 replay 或等价语义
- **AND** fake/real Sonora runner 的执行次数 SHALL 为一次，unknown replay SHALL 仍只要求 reconcile

#### Scenario: 幂等键冲突被拒绝
- **WHEN** owner A 使用已经存在的 key 提交不同的 Sonora read payload
- **THEN** 服务 SHALL 返回 HTTP `409` 与 `idempotency_conflict`
- **AND** SHALL 不修改原 job、不启动第二次 CLI、不覆盖原始 digest

### Requirement: Job records, calls and events SHALL be invisible across owners
所有 job、幂等记录、`call_ref`、SSE 订阅和状态查询 SHALL 按认证 owner 隔离。其它 owner 访问 job 或 call_ref 时 SHALL 按不存在处理（通常为 `404 not_found`），不得泄露资源存在性、Sonora 参数、状态、artifact 或 receipt。owner 隔离 SHALL 同时覆盖内存记录和 durable store。

#### Scenario: 跨 owner job 与 call_ref 不可见
- **WHEN** owner A 创建一个 Sonora job，随后 owner B 使用 A 的 `job_ref` 或 A 的 `call_ref` 请求详情、对账或订阅事件
- **THEN** API SHALL 返回 `404 not_found` 或等价的不存在响应
- **AND** owner B SHALL 收不到 A 的 job 事件、状态、参数、artifact_ref、receipt_ref 或 call_ref 详情
- **AND** A 的 job 记录不得被 B 的 reconcile 修改

### Requirement: Locked devices SHALL not expose Sonora payloads or external references
当 `deviceLocked(owner)` 为 true 时，HTTP job projection 与 SSE `ecosystem.job.updated` payload SHALL 共用同一脱敏 projector。锁屏投影 SHALL 保留最小的 `job_ref`、状态、revision、时间与 `reconcile_required`，但 SHALL 清空 Sonora params、查询文本、音频标题、上游 data、artifact URI、external URI、token 和内部 owner 字段，并 SHALL 使用 `redacted_preview: "已保护（锁屏）"`。锁屏状态不得通过浏览器、SSE 或错误详情外发敏感内容。

#### Scenario: 锁屏查询只返回脱敏 job
- **WHEN** owner A 的设备已锁屏，客户端请求 `GET /v1/ecosystem/jobs/:ref` 或收到该 job 的 SSE 更新
- **THEN** 响应与事件 SHALL 仅包含最小状态投影和 `redacted_preview: "已保护（锁屏）"`
- **AND** 不得出现原始 params、查询文本、音频标题、`artifact_ref`、外部 URI、上游 data、token 或 owner 内部字段

#### Scenario: 锁屏不触发敏感外发
- **WHEN** 设备锁屏时提交或对账一个 Sonora job
- **THEN** 服务 SHALL 按既有控制面锁屏策略返回 `423 device_locked` 或只执行不改变外部状态的安全本机操作
- **AND** 无论采用哪一种策略，均不得启动含敏感 payload 的外部 Sonora 请求，也不得以错误信息回显该 payload

### Requirement: SSE events SHALL use a stable name and monotonic job revision
job 状态创建、执行结算和对账变化 SHALL 发送固定事件名 `ecosystem.job.updated`。事件 SHALL 至少包含 `job_ref`、`status`、`reconcile_required`、`revision`，并按 owner/job revision 单调递增；断线重连时 `GET` 快照 SHALL 是权威来源，SSE 不得成为第二套状态存储。

#### Scenario: 状态变化通过同名事件按 revision 推送
- **WHEN** Sonora job 从 `queued` 进入 `running`，再进入 `succeeded` 或 `unknown`，随后可能完成 reconcile
- **THEN** 客户端 SHALL 收到同名 `ecosystem.job.updated` 事件，事件 revision SHALL 递增且不倒退
- **AND** 断线后以 `GET` 获取的 job SHALL 覆盖本地临时事件状态

### Requirement: Sonora readiness and capability gates SHALL fail closed
前端 SHALL 仅在 `ambient_hud.ecosystem_readiness.sonora` 明确表示可用且共享能力位严格为布尔 `true` 时渲染 `EcosystemActionDialog` 入口。能力字段缺失、未知、非严格布尔值、HUD 请求失败或 readiness 为 `optional_cli_missing` 时 SHALL 视为不可用，不得渲染可执行入口；后端仍 SHALL 独立校验 delegator、kind、参数和 owner。

#### Scenario: 能力未就绪时不渲染 Sonora 入口
- **WHEN** ambient HUD 缺失 `sonora` readiness、值为 `optional_cli_missing`/未知，或 capabilities 返回缺失/字符串形式的 enable flag
- **THEN** 前端 SHALL 不渲染可执行的 `EcosystemActionDialog` 或 submit 控件
- **AND** 页面 SHALL 保持可访问的不可用说明，不发起 Sonora 请求

#### Scenario: 能力恢复后入口才可用
- **WHEN** readiness 明确为 ready/configured gateway 且能力位严格为 `true`
- **THEN** 前端 SHALL 渲染 Sonora read 入口并允许提交
- **AND** 后端 SHALL 仍以服务端 allowlist 和 read-only kind 校验作为最终安全边界

### Requirement: The first slice SHALL keep ecosystem jobs separate from media jobs while reusing projection discipline
生态 job SHALL 保持独立的 `EcosystemJobService` 与 ecosystem HTTP/BFF 命名空间，不得把 Sonora 上游参数、call record 或状态直接塞入 `MediaGenerationService`、`MediaJobView` 或媒体路由；同时 SHALL 复用 media `projectJob` 的锁屏投影纪律与 `mediaJobAllowedActions()` 的 unknown 动作语义。

#### Scenario: 媒体生命周期回归不受生态 job 接入影响
- **WHEN** 既有 media job 执行 submit、project、reconcile 或 adopt，或现有 ecosystem delegator 执行非 Sonora 目标
- **THEN** 它们 SHALL 保持原有路由、schema、状态和动作语义
- **AND** 新增 ecosystem job SHALL 只新增自己的资源、事件和契约，不覆盖或改变 `MediaJobView`/`mediaJobAllowedActions()`

