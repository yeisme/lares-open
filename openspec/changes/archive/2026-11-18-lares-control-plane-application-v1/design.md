# 设计：统一 Application Command 与 Canonical Result

> 本文是规格阶段设计，不代表实现已完成。沿用 `personal-assistant-control-plane-v1` 的 aggregate、owner scope、Run/Event/Receipt 边界，并沿用 `lares-execution-spine-v1` 的未知、审计、事件和执行器隔离原则。

## 1. 架构目标与数据流

```mermaid
flowchart LR
  H[HTTP adapter\n/v1/*] --> N[Normalize + Identity]
  C[pa CLI adapter] --> N
  M[MCP adapter\npa.search / pa.execute] --> N
  N --> V[Action catalog + Schema validation]
  V --> I[Application Command\nowner actor action params idem digest]
  I --> A[Authorization + Approval guard]
  A --> T[(Canonical transaction\nrepository / event / outbox)]
  T --> R[Canonical Result\nstatus refs recovery events]
  T --> X[External effect worker]
  X -->|settle / unknown| T
  R --> HO[HTTP status + JSON]
  R --> CO[CLI summary/json/events/explain]
  R --> MO[MCP result + error]
  T --> PR[Snapshot / SSE / projections]
```

入口层只允许做：身份/租约上下文解析、协议字段解码、参数命名映射、输出格式化和传输级错误映射。入口层禁止做领域状态转换、直接写 repository、执行 provider 或自行判断 retry。

Application 层按以下顺序处理一个命令：

1. 解析并固定 `owner_ref`、`actor_ref`、`source`、`request_id`、`action_version`。
2. 从 action catalog 取 schema、读写属性、approval tier、幂等要求、兼容别名和恢复策略。
3. 规范化参数并计算 `payload_digest = sha256(canonical_json(params))`；不记录 raw prompt、凭据、Provider payload 或完整思维链。
4. 校验 owner scope、权限、Approval/confirm digest、资源 revision 和 idempotency。
5. 在一个 canonical transaction 中提交 admission、event、outbox 和 projection version；外部 I/O 不在事务内执行。
6. 返回 Canonical Result；外部 worker 之后只能以 command/ref/digest 结算、失败或标记 unknown。

## 2. Application Command

逻辑模型：

```json
{
  "schema": "assistant.application_command.v1",
  "command_ref": "cmd_…",
  "action": "run.stop",
  "action_version": "v1",
  "owner_ref": "owner_…",
  "actor_ref": "actor_…",
  "params": { "run_ref": "run_…", "reason": "user" },
  "payload_digest": "sha256:…",
  "idempotency": { "key": "idem_…", "required": true },
  "confirm_digest": null,
  "source": { "kind": "http|cli|mcp", "client_ref": "…", "request_ref": "…" }
}
```

`command_ref` 由控制面生成，不能由客户端冒充已有命令。`source` 只用于审计和输出偏好，不参与业务结果判定。参数 canonicalization 必须稳定处理对象键顺序、列表顺序（除非 schema 声明有序）、缺省值和 Unicode；禁止将未声明字段悄悄透传。

### Action catalog 最小字段

| 字段 | 说明 |
| --- | --- |
| `action` / `version` | 稳定动作名与合同版本，例如 `run.start@v1` |
| `read_only` | 是否不产生副作用；写动作必须要求幂等键 |
| `params_schema` | 类型、必填、长度、敏感字段和 canonicalization 规则 |
| `owner_scope` | actor/owner 检查方式，跨 owner 统一表现为 not found |
| `approval` | 所需 tier、confirm digest 和冒泡规则 |
| `recovery` | timeout、transport interruption、process loss 的状态与 reconcile 动作 |
| `compat_aliases` | 旧 HTTP/CLI/MCP 入口到 action 的映射；不得指向另一实现 |
| `cli_equivalent` / `mcp_equivalent` | 可发现的调用说明，不是独立业务实现 |

## 3. Canonical Result

Canonical Result 是所有入口的业务结果，不等同于 HTTP response 或 MCP JSON-RPC envelope：

```json
{
  "schema": "assistant.canonical_result.v1",
  "command_ref": "cmd_…",
  "action": "run.start",
  "status": "accepted|queued|running|succeeded|failed|unknown|replayed|reconcile_required",
  "outcome": "accepted|completed|denied|invalid|uncertain|null",
  "resource": { "kind": "run", "ref": "run_…", "revision": 3 },
  "receipt_ref": null,
  "events": { "cursor": "cur_…", "url": "/v1/runs/run_…/events" },
  "error": null,
  "recovery": { "kind": "poll|reconcile|ask_owner|none", "action": "run.reconcile", "retry_after_ms": 1000 },
  "replayed": false,
  "accepted_at": "2026-11-13T00:00:00Z"
}
```

约束：

- `succeeded` 只能在 canonical receipt/settlement 已提交后返回；执行器的“完成文本”不能替代 Receipt。
- `unknown` 表示副作用是否发生无法确定；必须带 `reconcile_required` recovery，不能映射成 `failed` 或自动重试。
- `replayed` 是幂等命中标志，原始 `command_ref`、resource ref、状态和 receipt 保持不变；它不是第二次执行。
- `error` 使用稳定 code、短安全 message、`retryable` 和结构化 recovery；不含 key、上游 URL、raw provider error、绝对主机路径或 prompt。
- 所有结果带 owner-safe resource refs；跨 owner 的资源查询保持 not found，不泄露存在性。

## 4. 三入口统一映射

| 层 | HTTP | CLI | MCP |
| --- | --- | --- | --- |
| 发现 | `/v1/capabilities`、action catalog | `capabilities`、`--explain` | `pa.search`、`pa://capabilities` |
| 提交 | JSON body + `Idempotency-Key` | 参数/`--params` + `--idempotency-key` | `pa.execute` + `idempotency_key` |
| 业务结果 | JSON Canonical Result；202/200/409/4xx 仅为传输提示 | stdout 渲染同一 result；exit code 由 status 映射 | `result` 内嵌同一 canonical payload；JSON-RPC 错误仅表示协议失败 |
| 进展 | `events_url` / SSE cursor / poll URL | `--events` 或 `events` action | events action/resource |
| 解释 | `recovery`、安全 error | `--explain` | `recovery_hint`、action card |

传输映射最低规则：缺身份为 401/协议错误，参数不合法为 400，owner 不可见为 404，幂等 payload 冲突为 409，已接受异步工作为 202；但这些码不得替换 canonical `status`。CLI 非零退出只表示调用或结果失败，不足以判断外部 effect 是否未发生。

## 5. 错误与恢复合同

| 场景 | canonical status | code | 是否自动重试 | 恢复 |
| --- | --- | --- | --- | --- |
| schema/参数错误 | `failed` | `invalid_params` | 否 | 修正同一新 command |
| 未授权/Approval 拒绝 | `failed` | `permission_denied` / `approval_denied` | 否 | `ask_owner` 或重新审批 |
| 同 key 同 digest | `replayed` | 无 | 否 | 读取原 result |
| 同 key 不同 digest | `failed` | `idempotency_conflict` | 否 | 新 key；不得覆盖 |
| 传输超时但无外部接收证据 | `unknown` | `transport_uncertain` | 否 | `reconcile` 原 command |
| 外部已可能执行，响应丢失 | `unknown` | `effect_uncertain` | 否 | 查询外部事实后 reconcile |
| worker lease 过期 | `unknown` | `worker_lost` | 否 | fencing 后 reconcile |
| 可证明未执行的可重试错误 | `failed` | `dependency_unavailable` | 受 catalog policy 限制 | backoff/poll 或 owner |
| cursor 过期 | `failed` | `cursor_expired` | 否 | 重新 snapshot，再续读 |

`reconcile` 必须引用原 `command_ref`、resource ref、payload digest、外部 opaque ref 和当前 revision。它只能选择：确认 succeeded、确认 failed、保持 unknown、或在明确证明未执行时生成新的受控 command；后者必须是新 idempotency key 并写明证据，不得静默重放。

## 6. 幂等、版本与并发

- 写动作（包括 stop、approval、reconcile、outbox settle、merge、外部通知）要求 idempotency key；只读 action 可省略但仍可带 request correlation。
- 唯一键逻辑为 `owner_ref + action + idempotency_key`。首次请求持久化 payload digest、command ref、canonical result 和 effect refs；同 digest 返回 replay，不重复写 event/outbox；不同 digest 返回 `idempotency_conflict`。
- 若资源有 revision，写操作还需 `expected_revision`；不匹配返回 `revision_conflict`，不得用最后写入覆盖并发更新。
- idempotency 记录在结果已落盘前不能宣称成功；事务失败则整个 admission 回滚，客户端可安全使用同 key 重试。
- key 不得包含凭据或 raw prompt；日志只保留不可逆摘要。保留期由 owner retention policy 决定，过期 key 不得在不确定副作用未 reconcile 时复用。

## 7. 兼容迁移与回滚路线

| 阶段 | 变更 | 门禁 |
| --- | --- | --- |
| M0 | 冻结 action catalog、schema、error registry、结果 fixture；现有入口不变 | 静态合同/fixture 校验 |
| M1 | 增加 Application Command/Result adapter，旧 handler 影子构造 command，不执行第二次 effect | canonical 等价性日志 |
| M2 | 读路径先 canonical read，旧响应由 result renderer 生成；旧字段保留 | HTTP/CLI/MCP contract tests |
| M3 | 选择一组低风险写 action 启用 canonical admission；旧写路径变为 facade | idempotency、failure injection、evidence |
| M4 | 按 action 切换外部 effect worker、reconcile 和 event projection；停止双写 | restart/unknown/reconcile 验收 |
| M5 | additive DB schema 与历史 backfill；旧 snapshot 只作兼容 projection | checksum、冲突停机、回滚演练 |
| M6 | 默认 canonical dispatch，旧 alias 进入弃用窗口并保留 discovery | migration dashboard、owner sign-off |

回滚只切 dispatch flag 或 action 版本，不删除新表、不重放 outbox、不覆盖较新的 canonical revision。兼容 adapter 可把新结果渲染为旧响应，但不能把 `unknown` 降级成 `failed`；必要时将入口置为只读并要求 reconcile。

## 8. 测试与验收矩阵

| 类别 | 必须覆盖 |
| --- | --- |
| 命令规范化 | 字段顺序、缺省值、Unicode、未知字段、敏感字段脱敏、digest 稳定 |
| 三入口合同 | HTTP/CLI/MCP 同 action、同 digest、同 canonical payload、同错误 code |
| 状态与恢复 | accepted/queued/running/succeeded/failed/unknown/replayed/reconcile_required；timeout、断线、进程丢失、重启 |
| 幂等并发 | replay、payload conflict、事务回滚、revision conflict、双 worker fencing |
| 安全边界 | owner 隔离、Approval/confirm digest、无 key/raw payload/主机绝对路径泄漏 |
| 兼容迁移 | 旧 alias、双读等价、禁止双写、backfill 冲突、feature flag rollback |
| 端到端 | submit → event → receipt/unknown → reconcile → final result；不调用真实付费模型 |

阶段性验收以 `openspec validate lares-control-plane-application-v1 --strict --no-interactive` 为文档门禁。后续实现验收应使用项目已有 `bun test`、`bun run typecheck`、`bun run check` 及针对性 contract/integration evidence；本规格阶段不执行这些实现检查。
