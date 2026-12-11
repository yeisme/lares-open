# 设计：Lares Run Kernel v1

> 本文只冻结接口和不变量，不代表实现已完成。所有状态、事件和 receipt 均属于 owner-scoped canonical state。

## 1. 总体数据流

```mermaid
flowchart LR
  CMD[ApplicationCommand] --> ADMIT[Run admission + idempotency]
  ADMIT --> LIFE[RunLifecycle aggregate]
  LIFE --> TX[(Repository transaction)]
  TX --> EVT[EventSpine: dedupe + seq]
  TX --> OUT[Outbox / worker lease]
  OUT --> EXT[Herdr or RuntimeDriver]
  EXT -->|event| EVT
  EXT -->|effect result| REC[ReceiptGate]
  REC --> LIFE
  LIFE --> RES[CanonicalResult]
  EVT --> PROJ[Run events / projections]
  UNKNOWN[transport/process uncertainty] --> RECON[Reconcile port]
  RECON -->|evidence only| REC
  RECON -->|new command only if proven not-run| ADMIT
  LIFE --> GOAL[Goal evidence reference only]
```

外部 I/O 永远在 canonical transaction 之外。事务先写 admission、版本、event 和 outbox；worker 以 lease/fencing token 执行。worker 的结果只有在 `command_ref + run_ref + attempt_ref + payload_digest` 匹配时才可结算。

## 2. RunLifecycle

### 2.1 状态和转换

```mermaid
stateDiagram-v2
  [*] --> accepted
  accepted --> queued: admission committed
  queued --> running: worker lease acquired
  running --> cancelling: cancel requested
  cancelling --> cancelled: stop confirmed
  cancelling --> unknown: stop/effect uncertain
  running --> succeeded: ReceiptGate accepted
  running --> failed: proven no-effect failure
  running --> unknown: timeout / process loss / ambiguous effect
  queued --> failed: proven no-effect admission failure
  unknown --> reconciling: explicit reconcile command
  reconciling --> succeeded: evidence confirms receipt
  reconciling --> failed: evidence proves no effect
  reconciling --> unknown: evidence insufficient
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
```

- `accepted` 表示 admission 已提交，不表示执行开始；`queued`/`running` 只由控制面事件推进。
- `succeeded` 必须有控制面签发的 `ExecutionReceipt` 或等价 canonical settlement；执行器自报 `done` 不足够。
- `unknown` 是事实状态，不是错误别名。它必须携带 `reconcile_required`，禁止自动重试、自动补发或自动转 `failed`。
- 终态 revision 仍可追加 `reconcile`/审计事件，但不得回写为另一终态，除非 reconcile 产生新的明确证据并遵循版本条件。
- Goal 只接收 `CompletionEvidence` 引用；Run 任何状态转换都不能直接写 `Goal.completed`。

### 2.2 逻辑接口草图

```ts
interface RunRepository {
  admit(command: ApplicationCommand): Promise<AdmissionResult>;
  transition(input: {
    runRef: string; expectedRevision: number; event: RunTransitionEvent;
    fencingToken?: string;
  }): Promise<RunSnapshot>;
  appendEvent(event: RunEventInput): Promise<{ eventRef: string; replayed: boolean }>;
  read(runRef: string, ownerRef: string): Promise<RunSnapshot | null>;
  withTransaction<T>(fn: (tx: RunTransaction) => Promise<T>): Promise<T>;
}

interface ReconcilePort {
  inspect(input: { commandRef: string; runRef: string; attemptRef?: string;
    payloadDigest: string; opaqueRefs: string[] }): Promise<ReconcileEvidence>;
}

interface ReceiptGate {
  verify(receipt: ExecutionReceipt, run: RunSnapshot): Promise<ReceiptDecision>;
}
```

Port 返回 domain result，不暴露 SQL、provider response、绝对路径或原始 prompt。跨 owner 的 `read` 返回 null；不得用权限错误泄露存在性。

## 3. EventSpine 合同

`assistant.run_event.v1` 是 Observation 的执行子类型，唯一键为 `(owner_ref, dedupe_key)`，`seq` 由控制面分配。来源优先级为 `native > hook > transcript`：低优先级只补空字段，不覆盖高优先级 `status`、`ended_at` 或实际 usage。正文、diff、完整命令和工具参数只进入本地 blob，事件表只保留脱敏摘要和 `evidence_ref`。

Herdr 断开时写 `observability.gap`，记录时间区间和安全的 source metadata；Run 状态保持原值。transcript 回填只在终态后 15 分钟内尝试，迟到或无法去重的数据保持 gap/unknown，不重写生命周期。

## 4. ReceiptGate 与 Goal 边界

Receipt 必须包含 `run_ref`、`brief_ref`（如适用）、规范化验收命令结果、控制面执行者、worktree/cwd 安全引用、checkpoint/diff 摘要和 receipt digest。控制面重跑验收命令，不能信任执行器 stdout。缺 receipt、命令超时、租约丢失或输出不可验证均进入 `unknown`/`reconcile_required`。

Receipt 被接受后只允许：Run → `succeeded`，brief → `delivered/accepted`（按上层合同）。Goal 仍需显式 `CompletionEvidence`；evidence 可引用 receipt，但不自动完成 Goal。

## 5. Reconcile 与 unknown 恢复

Reconcile 输入固定绑定原 command/ref/digest/revision/opaque refs，输出三类证据：`effect_confirmed`、`no_effect_proven`、`insufficient`. `effect_confirmed` 只能补齐原 Run 的 receipt/settlement；`no_effect_proven` 才能让新 command（新 idempotency key）重新 admission；`insufficient` 保持 unknown。任何 worker 重启、HTTP 断开、SIGKILL、cancel 无确认都默认走此路径。

恢复优先级：读取本地 canonical event/receipt → 查询受控执行器事实 → 校验外部 opaque ref → 写入 reconcile event。禁止用“再次调用同一 provider”作为查询手段；禁止把 transport timeout 当作 no-effect。

## 6. Repository port 与 migration

### 6.1 Port 分层

1. `RunRepository`：aggregate snapshot、revision、owner scope、transition。
2. `RunEventRepository`：dedupe、seq、source merge、cursor。
3. `ReceiptRepository`：receipt blob/ref、verification result、receipt digest。
4. `RunOutboxRepository`：事务内 enqueue、lease、ack/fence、reconcile marker。
5. `GoalEvidencePort`：只写 evidence reference，不拥有 Goal 状态机。

每一层都必须支持 fake/in-memory contract test 和旧 repository adapter；adapter 不得自行触发外部 effect。

### 6.2 迁移阶段

- M0：冻结字段、状态转换、索引、fixtures 和 checksum。
- M1：旧 snapshot 双读，构造 canonical snapshot 做 shadow diff；冲突记录而不写回。
- M2：新写入 additive canonical tables，旧 projection 由 canonical state 生成。
- M3：按 Run 类型切换 dispatch，禁止旧路径和新路径同时发 effect。
- M4：迁移历史事件/receipt；无 owner、digest、revision 证据的记录标为 `reconcile_required`。
- M5：保留兼容读窗口，回滚只切 flag，不删除 canonical 数据。

## 7. 失败恢复与安全

| 失败 | 状态 | 恢复 |
| --- | --- | --- |
| admission transaction rollback | 无新 Run | 同一 key 可安全重试 |
| lease/fencing 失败 | 原状态不变或 `unknown` | 旧 worker 不得 settle，走 reconcile |
| Herdr gap | 原状态不变 | gap event + transcript 回填 |
| receipt 缺失/验收超时 | `unknown` | 只允许 reconcile |
| event duplicate | 原结果 + `replayed` | 返回已有 event，不追加 |
| migration conflict | `reconcile_required` 标记 | 人工审查/定向 backfill |

## 8. 测试矩阵与实现验收

| 类别 | 覆盖 |
| --- | --- |
| 状态机 | 合法/非法 transition、revision、终态、fencing |
| EventSpine | dedupe、来源升级、gap、cursor、脱敏、15 分钟窗口 |
| ReceiptGate | 缺 receipt、验收命令失败、receipt digest、Goal 不变 |
| Reconcile | confirmed/no-effect/insufficient、unknown 不重放、进程重启 |
| Repository | port contract、事务回滚、旧 adapter、shadow diff、backfill 冲突 |
| 安全 | owner 隔离、敏感值/绝对路径/正文不出 metadata |

后续实现验收命令：`bun test tests/run-kernel.test.ts tests/run-event-spine.test.ts tests/reconcile.test.ts`、`bun run typecheck`、`bun run lint`、`openspec validate lares-run-kernel-v1 --strict --no-interactive`。本阶段不运行这些实现检查，只运行三个 OpenSpec validate。
