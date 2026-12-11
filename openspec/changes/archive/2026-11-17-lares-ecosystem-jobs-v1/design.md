# 技术与架构设计：lares-ecosystem-jobs-v1

## 1. 设计原则与边界

本片把现有 `EcosystemDelegatorHub` 的真实 Sonora 执行器套进一个独立的 `EcosystemJobService`。服务负责 job 的生命周期、持久化/内存投影、幂等、owner 校验、锁屏脱敏和 SSE；委派器负责 Sonora argv 白名单、CLI 可用性、进程超时和 `assistant.ecosystem_delegation.v1` 结果。job 服务不复制 `delegateSonora` 的 CLI 参数规则，也不把 ecosystem 代码塞进 `server/src/media/`。

共享类型建议放在 `packages/contracts/src/ecosystem-job.ts`，以 `EcosystemJobView`、`EcosystemJobStatus`、`EcosystemJobAllowedActions` 与 `ecosystemJobAllowedActions()` 为单一客户端语义来源。服务端由于包边界限制可保留镜像类型，但必须由契约 conformance test 校验字段和枚举一致。

Sonora 的第一片只允许 `kind: 'read'`。现有 delegator 已有 `delegateSonora(owner, request)`，其 `kind` 默认 read，并通过既有 `argvFor('sonora', kind, params)` 组装命令。服务应将请求规范化为 `{ delegator: 'sonora', kind: 'read', params }` 后调用该方法；不得让客户端直接提交 argv。

## 2. Job 状态机

```mermaid
stateDiagram-v2
    [*] --> queued: submitJob + Idempotency-Key
    queued --> running: service dispatches delegateSonora(read)
    running --> succeeded: status=succeeded + artifact_ref/receipt_ref
    running --> failed: status=denied/failed + stable error
    running --> unknown: timeout/transport ambiguity + call_ref
    unknown --> unknown: reconcile sees upstream unresolved
    unknown --> succeeded: reconcileGatewayCall -> succeeded
    unknown --> failed: reconcileGatewayCall -> denied/failed
    succeeded --> [*]
    failed --> [*]

    note right of unknown
      reconcile_required=true
      only reconcile is allowed
      no resubmit/retry
    end note
```

### 状态语义

- `queued` / `running` 是本机 job 视图，用于 SSE 和前端加载态；真实执行结束后以委派结果为准。
- 委派器 `succeeded` 映射为 job `succeeded`，保留 `artifact_ref`、`receipt_ref` 和安全的结果摘要；`unavailable` 或明确 CLI 失败映射为 `failed`，保留稳定 `error_code`，不把 CLI 错误文本直接投影到锁屏。
- 委派器 `unknown` 映射为 job `unknown`，保留 `call_ref`，设置 `reconcile_required: true`。它代表调用可能已经被 Sonora 接收，不能通过再次 submit 消除不确定性。
- 对账只更新本机 owner-scoped call record，不重新执行 CLI；若没有可靠的上游结论，job 继续为 `unknown`。
- **命名风险**：`EcosystemDelegatorHub` 内 call record 表（`this.calls`，key 为 `${owner}:${callRef}`）对所有 delegator 共用，`delegate()` 在 `unknown` 时会对任意 delegator 写入记录；但对外公开方法 `gatewayCallStatus` / `reconcileGatewayCall` 只有 gateway 语义的名字。本片 SHALL 将其泛化为 delegator 无关的入口（例如 `callStatus(owner, callRef)` / `reconcileCall(owner, callRef, resolved)`，保留旧名作薄封装以兼容既有 gateway 调用方），或为 Sonora 新增等价方法，避免实现者误以为 Sonora 不可对账。
- 本片不提供 failed job 的重发动作。未来若需要 resubmit，应先定义新的幂等键和明确的用户动作，不得从 `unknown` 隐式转入重发。

## 3. 请求链路与模块责任

```mermaid
flowchart LR
    UI["EcosystemActionDialog<br/>Sonora read"] -->|HTTP JSON + Idempotency-Key| Route["/v1/ecosystem/jobs<br/>HTTP route"]
    Route --> Service["EcosystemJobService<br/>owner/idempotency/lock/project/SSE"]
    Service --> Hub["EcosystemDelegatorHub<br/>delegateSonora(owner, read)"]
    Hub --> CLI["Sonora CLI<br/>read/query"]
    CLI --> Hub
    Hub --> Service
    Service --> Store["Job store<br/>owner-scoped record + call_ref"]
    Service -->|ecosystem.job.updated| SSE["SSE stream"]
    SSE --> UI
    UI -->|unknown only| Reconcile["POST .../:ref/reconcile"]
    Reconcile --> Service
    Service -->|reconcile only| HubStatus["callStatus / reconcileCall (delegator-agnostic)"]

    Readiness["ambient_hud.ecosystem_readiness.sonora"] -. fail-closed gate .-> UI
    Locked["deviceLocked(owner)"] -. redact .-> Service
```

### HTTP 资源

路由名称以现有 `/v1/media/jobs` 形态为参照，但保持 ecosystem 领域独立：

- `POST /v1/ecosystem/jobs`：仅接受 Sonora `read` 请求和 `Idempotency-Key`；缺失幂等键返回 `400 idempotency_key_required`，相同键不同 payload 返回 `409 idempotency_conflict`。
- `GET /v1/ecosystem/jobs`：只列出当前 owner 的 job。
- `GET /v1/ecosystem/jobs/:ref`：只读取当前 owner 的 job；其它 owner 按 `404 not_found` 处理，不泄露 job 是否存在。
- `POST /v1/ecosystem/jobs/:ref/reconcile`：仅对 `unknown` / `reconcile_required` job 可用；对已结算 job 返回 `already_settled`，不执行 CLI。
- SSE 复用现有控制面传输/事件设施，事件名固定为 `ecosystem.job.updated`，事件 payload 带 `job_ref`、`status`、`reconcile_required`、`revision`；结果完成态可带 artifact/receipt 引用，锁屏态只带安全投影。

错误码采用英文稳定 key：`idempotency_key_required`、`idempotency_conflict`、`not_found`、`device_locked`、`reconcile_required`、`owner_forbidden`（如路由层需要区分时也不得暴露资源存在性）、`invalid_argument`、`cli_unavailable`。

## 4. 复用 media job 壳的语义，而不是复用模块

### `projectJob` 语义

`MediaGenerationService.projectJob()` 的关键不是媒体字段，而是投影纪律：先按 owner 取内部记录，再删除 `owner_ref`、内部引用和扣费计划等控制面字段；锁屏时返回允许展示的最小字段、清空 prompt/参考 URI/外部 artifact URI，并以 `redacted_preview: '已保护（锁屏）'` 代替敏感内容。`EcosystemJobService.projectJob()` SHALL 采用同一原则：

- 非锁屏：可以返回 `job_ref`、`delegator: 'sonora'`、`kind: 'read'`、状态、revision、时间、`reconcile_required`、`receipt_ref`，以及经过白名单的 artifact/结果引用。
- 锁屏：保留 job 标识、状态、时间、revision 和对账所需布尔位；清空 `params`、音频标题、查询文本、`artifact_ref`、`external_uri`、上游 `data`，并返回 `redacted_preview: '已保护（锁屏）'`。
- SSE 与 `GET` 必须走同一个 projector，防止 HTTP 已脱敏而实时事件泄露。

### `mediaJobAllowedActions` 语义

`ecosystemJobAllowedActions()` SHALL 对齐 media 的三位动作语义但不直接把媒体 `mode` 带入生态契约：

```text
unknown 或 reconcile_required => { canReconcile: true, canResubmit: false }
其它状态                   => { canReconcile: false, canResubmit: false }
```

本片不提供 adopt。UI 只在 `canReconcile` 为 true 时显示「对账核实」，文案明确「不重发」；不得出现「重试」「再次执行」按钮。即便服务端收到 submit，也必须先通过幂等和状态门禁，不得让前端绕过 action policy。

## 5. Tier 2 `payload_digest` 预览→确认：本片关闭

Sonora read 不启用 `kind: 'action'`，因此本片不生成 Tier 2 的 `payload_digest`，不要求 `expected_revision`/`confirmed`，也不显示「确认执行」二步按钮。理由是 read 只查询既有 Sonora 能力，不改变外部状态；强行把它包装成 action 会制造虚假的审批语义，并把后续写操作的风险门禁提前扩散到首片。

代码层仍须明确拒绝客户端传入 `kind: 'action'`，返回 `400 invalid_argument` 或 `409 tier2_approval_required`（以现有 API 错误规范为准），不能静默降级为 read。后续 Sonora 写操作必须新建变更，至少包含稳定 preview、服务端重算 `payload_digest`、确认时校验 digest/revision、审计 receipt 与 unknown 对账。

## 6. 安全、不变量与隔离

### Owner 隔离

所有 job store key、幂等键、call record 查询和 SSE 订阅都以认证 owner 为边界。幂等作用域固定为 `${owner}:ecosystem_job:${idempotency_key}`，禁止使用全局 key；`call_ref` 查询委托给已有 `callOf(owner, callRef)`，跨 owner 视为不存在。错误响应与时间行为不得暴露另一个 owner 的 job、Sonora 参数、receipt 或 call 状态。

### 幂等与重放

服务在执行前以规范化 raw payload 计算 digest，并原子记录 `(owner, scope, idempotency_key, digest, job_ref)`。同 owner 同键同 digest 返回原 job 且不再次调用 Hub；同键不同 digest 返回 `409 idempotency_conflict`。并发相同键请求必须共享同一个 in-flight promise 或由 store 的原子检查保证单次执行，不能产生两个 Sonora CLI 进程。`unknown` 重放仍返回原 job 和 `reconcile_required`，绝不借重放之名重发。

### 锁屏与外发

`deviceLocked(owner)` 在创建/对账前按现有 media 约定阻断会改变外部状态的操作；read 的具体策略由实现确认，但无论允许查询还是返回 `423 device_locked`，任何锁屏投影都必须脱敏。不得把音频标题、params、查询文本、上游 data、URI 或凭据写入浏览器 SSE。若统一采用 `423`，UI 应显示解锁提示而非重试按钮。

### 能力位 fail-closed

`AdaptivePaneDeck` 只能在 `hud.ecosystem_readiness.sonora` 为可用值时渲染入口；缺失 HUD、未知值、能力接口失败或非严格布尔能力位均按不可用处理。能力不足时不渲染可执行 dialog，也不通过 URL 直接打开隐藏入口。后端仍需校验 readiness/allowlist，前端门禁不是安全边界。

## 7. 持久化与事件

初版可沿用控制面的 memory-first store 约定，但记录必须具备 `schema: 'assistant.ecosystem_job.v1'`、`owner_ref`（内部字段，不投影）、`job_ref`、`revision`、`idempotency_scope`、`payload_digest`、Sonora delegator result、时间戳和 `call_ref`。若使用已有 durable store，迁移需以 `CREATE TABLE IF NOT EXISTS` 或等价增量方式完成，不影响现有 media jobs。

每次状态或 revision 变化发送一个 `ecosystem.job.updated`：创建至少发送一次 `queued`/`running`，委派结束发送终态，对账发送结算或仍未知。事件顺序按 owner/job revision 单调递增；重连后的 GET 是权威快照，SSE 只是增量提示。锁屏事件与 GET 共用 projector。

## 8. 回滚与兼容

- 能力位关闭或 readiness 不可用时，前端隐藏入口；既有 `ecosystem_delegation.v1` 调用、媒体 job 路由和其它生态 delegator 不受影响。
- 服务端路由可独立卸载，已有 `delegateSonora` 与 ambient HUD 继续工作；回滚不得删除旧 job 记录或改写旧 media 数据。
- 若发现事件 schema 或幂等实现问题，先停止新 job submit，保留 GET/reconcile 只读能力，并通过 feature flag 关闭前端入口；不得对 unknown 自动补发。
