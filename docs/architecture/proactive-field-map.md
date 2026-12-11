status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Proactive Wave 0 字段映射

这张表是主动 Agent Wave 0 的 Step 0 闸门。左侧记录计划要消费的字段，右侧只引用主仓当前真实定义。服务端原始投影和客户端归一化投影分开记录，缺失字段明确标为「不存在，需新建」。

## HerdrAgentProjection 主仓真源

| 计划字段或语义 | 真实字段 / 枚举 | 真实出处 | 本计划消费方式 | 差异与降级 |
| --- | --- | --- | --- | --- |
| 站点 ID | `pane_ref: string` | `server/src/core.ts:488-489` | Adapter 的 `stationId` | 直接使用，不另造 ID |
| owner | `owner_ref: string` | `server/src/core.ts:489` | 保留在上层调用上下文 | Adapter 输出暂不重复携带 |
| 工作区 | `workspace_ref: string` | `server/src/core.ts:491` | 作为上下文引用定位器 | 真实存在 |
| agent 身份 | `agent_ref: string` | `server/src/core.ts:492` | 缺少显示名时作为 `displayName` | 真实存在 |
| 会话身份 | `agent_session_ref: string` | `server/src/core.ts:493` | 后续意图契约的 `contextRefs` / run 关联 | 真实存在 |
| 原始状态 | `state: idle | working | blocked | unknown | disconnected | events_lost` | `server/src/core.ts:494` | Adapter 的 `rawPhase` 与 canonical phase 输入 | 只有六个服务端值，不是 UI 八态 |
| 状态序号 | `state_seq: number` | `server/src/core.ts:495` | 后续用于事件顺序与断点审计 | 真实存在 |
| 来源 | `source: string` | `server/src/core.ts:496` | Adapter 的 `roleKind` 兜底与溯源 | 真实存在但不是角色枚举 |
| 恢复能力 | `resume_capability: available | unavailable | blocked` | `server/src/core.ts:497` | 后续检查点是否可续接 | 真实存在 |
| 控制者 | `controller_owner?: string` | `server/src/core.ts:498` | 权限/接管边界上下文 | 缺省表示未接入 |
| 事件丢失 | `events_lost?: boolean` | `server/src/core.ts:499` | 与 `events_lost` 状态共同降级为错误态 | 可选，缺省不是 false 结论 |
| 终端 | `terminal_id?: string` | `server/src/core.ts:500` | 后续 Run/Herdr 关联 | 缺省表示未接入 |
| 父终端 | `parent_terminal_id?: string | null` | `server/src/core.ts:501` | 层级溯源 | 缺省与明确 null 保持区分 |
| 父 Agent | `parent_agent_ref?: string | null` | `server/src/core.ts:502-503` | 后续站点层级与意图范围 | 三态字段：缺失=未接入，null=明确顶层，值=父级 |
| 模板名 | `template_name?: string` | `server/src/core.ts:504` | `displayName` 优先值 | 缺省回退 `agent_ref` |
| 机器 / worktree / branch | `machine_ref?`, `worktree_ref?`, `branch?` | `server/src/core.ts:505-507` | 后续上下文与影响范围证据 | 缺省均表示未接入 |
| 回合序号 | `turn_seq?: number` | `server/src/core.ts:508` | 后续检查点/事件游标 | 缺省表示未接入 |
| 标签 | `labels?: Record<string, string>` | `server/src/core.ts:509` | 角色与领域标签的可选来源 | 不把缺省推断为某角色 |
| 可观测性 | `observability_state?: HerdrObservabilityState` | `server/src/core.ts:510` | 断线/事件丢失的辅助证据 | 以原始 `state` 为主 |
| 注意力 | `attention?: AttentionState` | `server/src/core.ts:511` | 后续待人工队列 | Step 0 不推导风险 |
| 最近观测 | `last_seen_at: string` | `server/src/core.ts:512` | Adapter 的 `updatedAtIso` | 真实必填 ISO 字符串 |
| 运行引用 | `run_ref` | `server/src/core.ts:487-513` 的原始类型不存在，`projectPane` 返回类型在 `server/src/core.ts:4873` 附加 | Adapter 的 `activeRunId` | **原始字段不存在，需新建/使用投影扩展；缺省规范化为 null** |
| 显示名 | `displayName` | 主仓类型不存在 | Adapter 从 `template_name ?? agent_ref` 生成 | **不存在，需新建领域字段；不把 role 猜成名称** |
| 角色类型 | `roleKind` | 主仓类型不存在 | Adapter 取 `labels.role ?? source` | **不存在，需新建稳定枚举；当前只保留字符串溯源** |

## 状态枚举一对一映射

| 主仓服务端原值 | UI 八态真实来源 | Adapter canonical phase | 文案出处与消费规则 |
| --- | --- | --- | --- |
| `working` | `working` | `running` | `packages/ui-kit/src/monitor.tsx:20-33,42-43`，显示「工作中」 |
| `idle` | `idle` | `idle` | 同上，显示「空闲」 |
| `blocked` | `blocked` | `checkpoint_blocked` | 同上，显示「受阻」；后续由检查点承载原因 |
| `unknown` | `unknown` | `error` | 同上，显示「状态不明 · 等待对账」；不归零、不改成 idle |
| `disconnected` | `lost` | `error` | 同上，显示「事件丢失」；保留原值 |
| `events_lost` | `lost` | `error` | 同上，显示「事件丢失」；保留原值 |
| `waiting` | 服务端原始枚举不存在 | `awaiting_contract` | **不存在，需新建或由后续意图/检查点投影提供**，不能由服务端缺字段推断 |
| `offline` | 服务端原始枚举不存在 | `error` | **不存在，需新建；当前不把断线误称离线** |
| `done` | 服务端原始枚举不存在 | `completed` | **不存在，需新建；必须由 Run 终态或结果报告证明** |

## Step 1/2 计划字段差异

| 计划字段 | 主仓现状 | 处理决定 |
| --- | --- | --- |
| `activeRunId` | 原始 `HerdrAgentProjection` 不存在，投影扩展可能有 `run_ref` | Adapter 读取可选扩展，缺省为 `null` |
| `roleKind` | 不存在 | 暂用 `labels.role ?? source` 作为可追溯字符串，稳定枚举留给后续变更 |
| `waiting` / `offline` / `done` 原始状态 | 不存在 | 不在 Step 0 猜测，分别由契约/Run/结果报告后续证明 |
| `agentStateCopy` | 不是服务端字段，是 UI 函数 | 所有展示继续调用 `agentStateCopy`，不复制文案 |
| 计划中的 `packages/contracts` 依赖 | 已存在，依赖 `zod` | Step 1 复用仓库已有 Zod，不新增依赖 |

## Adapter 三态规则

- 可选字段缺失表示「未接入」，Adapter 只在领域字段要求 nullable 时归一化为 `null`。
- 明确 `null` 表示「已接入且明确无值」，例如 `parent_agent_ref: null` 表示明确顶层。
- 有值才参与消费。未知原始状态保留在 `rawPhase`，canonical phase 为 `error`，不静默改成 `idle`。
