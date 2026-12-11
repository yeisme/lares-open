# Lares Wave 17 生产级治理支柱技术设计

## 1. 总体架构与子 PR 依赖编排

Wave 17（P3）在 Wave 15B（`W15B-2` 资产契约）与 Wave 16（`W16-1..W16-4b` 控制面收敛与 `core.ts` 拆分）建立的单脊柱之上，补齐多租户鉴权、预算配额审计、DAG 委派 SLA 与统一资产/记忆治理四大支柱，拆分为 5 个有界子 PR（单次暂存严格 `<= 50` 路径）：

```mermaid
flowchart TB
    subgraph Upstream["上游前置（Wave 15B / Wave 16）"]
        W15B2["W15B-2<br/>@pa/contracts/src/asset-registry.ts<br/>asset-uri.ts 八前缀扩展"]
        W161["W16-1<br/>非 Git RunKernel / Checkpoint"]
        W162B["W16-2b<br/>TriggerDispatcher / Automation"]
        W163["W16-3<br/>ChannelGateway / 统一 /inbox"]
        W164B["W16-4b<br/>core.ts 拆分(approvals/subagents)<br/>AgentTeam + GroupThread"]
    end

    subgraph W17["Wave 17：P3 生产级治理支柱"]
        W171["W17-1 (~28 路径)<br/>Workspace RBAC + Standing-Grant (top_level_only)"]
        W172["W17-2 (~24 路径)<br/>Pre-Flight 4 级预扣 + 多 Provider 配额 + 哈希链审计"]
        W173["W17-3 (~30 路径)<br/>TeamRunGraph DAG + DelegationPacket + TriageIntake + 5s/10s SLA"]
        W174A["W17-4a (~32 路径)<br/>AssetAndMemoryService + /memory approval 后端 + client-core 合并"]
        W174B["W17-4b (~18 路径)<br/>/assets + /inbox + MemorySkillStudio/SkillAssets 前端收敛"]
    end

    W161 --> W171
    W162B --> W171
    W163 --> W171
    W164B --> W171
    W171 --> W172 --> W173
    W15B2 -.-> W174A
    W171 --> W174A --> W174B
```

> **波次内并行分支串行合入规则**：`W17-2 -> W17-3` 与 `W17-4a -> W17-4b` 可在 `W17-1` 合入后并行开发，但合入 `develop` 时须对共享文件执行串行 rebase 与合并：`W17-2`、`W17-3` 与 `W17-4a` 串行合入 `server/src/db/`、`server/src/http/server.ts`（推荐 `W17-2 -> W17-4a`）；`W17-3` 与 `W17-4b` 串行合入 `apps/web/src/components/inbox/OmnichannelInbox.tsx`（推荐 `W17-3 -> W17-4b`）；`W17-2` 与 `W17-4b` 串行合入 `apps/web/src/pages/system/SystemPage.tsx`（推荐 `W17-2 -> W17-4b` rebase 后合入）。

---

## 2. 多用户 Workspace RBAC 与 `top_level_only` 常驻授权账本（`W17-1`）

### 2.1 基线差距与鉴权边界

`origin/develop@a2afc3a` 中 `server/src/http/auth.ts:95-134` 的 `resolveOwner(request)` 仅返回单个 `owner` 字符串；在 `proxy` 模式 `:118-119` 直接将非 `PA_OWNER_REF` 请求拒为 `404`。Wave 17 将身份解析扩展为 `ResolvedActorContext`（保留 `resolveOwner` 向后兼容签名供既有单用户路径消费），由 `http/server.ts:10,98,438,514,553` 统一接入 Workspace RBAC 中间件，对未授权跨 Workspace 或越权角色返回 **`403 forbidden`**（绝不静默降级或假装成功）。

```mermaid
flowchart LR
    REQ["HTTP / WS / MCP 请求"] --> AUTH["resolveActorContext()<br/>(session / proxy / dev_owner)"]
    AUTH -->|未认证| E401["401 authentication_required"]
    AUTH -->|已认证 actor_id| WS["解析目标 workspace_ref<br/>(缺省: 桌面首启 ws_personal)"]
    WS --> MEM["校验 workspace_members<br/>role: owner | admin | operator | viewer"]
    MEM -->|非成员| E403A["403 forbidden (not_workspace_member)"]
    MEM -->|成员角色不足| E403B["403 forbidden (insufficient_role)"]
    MEM -->|校验 resource_acls| ACL["bot_ref / team_ref / connector_ref / asset_ref"]
    ACL -->|ACL 拒绝| E403C["403 forbidden (acl_denied)"]
    ACL -->|通过| EXEC["进入业务路由与 Standing-Grant 核验"]
```

### 2.2 Standing-Grant 生命周期与 `top_level_only` 状态机

`assistant_approval_grants` 与 `server/src/core.ts:944`（`deviceLocked`）及 Wave 16 待建的 `server/src/approvals/` 联动：

```mermaid
stateDiagram-v2
    [*] --> active: 顶级人类 owner/admin 在 /inbox 或 /system 签发
    active --> active: 命中 pattern 且 used_count < max_uses\n(递增 used_count)
    active --> downgraded_locked: deviceLocked === true\n(强制 ask_mode = 'always')
    downgraded_locked --> active: 生物识别/PIN 解锁成功\n(恢复原 ask_mode)
    active --> exhausted: used_count >= max_uses
    active --> expired: now >= expires_at
    active --> revoked: 人类在 /system 或 /inbox 一键吊销\n(写入 revoked_at)
    downgraded_locked --> revoked: 人类吊销
    exhausted --> [*]
    expired --> [*]
    revoked --> [*]
```

**权限隔离铁律（`top_level_only`）**：
1. 任何 `depth >= 1` 的子 Agent 或外部 Herdr 终端插件请求高危动作（`command` / `tool` / `connector_egress` / `memory_write`）时，仅可匹配既有有效 `assistant_approval_grants`（非 `deviceLocked` 且未超限）或向上冒泡创建根审批单。
2. `POST /v1/approvals/grants`、`PATCH /v1/approvals/grants/:ref` 与 `POST /v1/workspaces/:ref/members` 强制校验 `actor.actor_kind === 'human'` 且 `caller_depth === 0`（`top_level_only`）；任何 `bot_actor`、子 Agent Run 上下文或批量自动化调用试图创建/提权常驻 `"Always"` 规则，一律在服务端以 `403 forbidden`（`error_code: 'top_level_only_violation'`）拒绝并写入审计链。

### 2.3 Drizzle 表结构与 TypeScript 接口（PGlite / PostgreSQL 同构）

```typescript
// server/src/db/schema.ts (W17-1 增量表定义)
// 1. workspaces: workspace_ref (PK), slug, name, mode ('personal' | 'team'), owner_user_ref, created_at
// 2. workspace_members: (workspace_ref, user_ref) PK, role ('owner' | 'admin' | 'operator' | 'viewer'), joined_at
// 3. actor_identities: actor_id (PK), workspace_ref, actor_kind ('human' | 'bot_actor'), subject_ref, display_name, state
// 4. resource_acls: acl_id (PK), workspace_ref, resource_kind ('bot_ref' | 'team_ref' | 'connector_ref' | 'asset_ref'),
//                   resource_ref, principal_kind ('user' | 'bot' | 'role'), principal_ref, permission ('read' | 'use' | 'edit' | 'admin')
// 5. assistant_approval_grants: grant_ref (PK), workspace_ref, owner_ref, subject_kind ('bot' | 'team'), subject_ref,
//    capability_scope ('command' | 'tool' | 'connector_egress' | 'memory_write'), pattern, security_mode ('deny' | 'allowlist' | 'full'),
//    ask_mode ('off' | 'on_miss' | 'always'), max_uses (nullable int), used_count (int default 0),
//    expires_at (nullable timestamptz), revoked_at (nullable timestamptz), granted_by_user_ref, top_level_only (boolean default true)

export type WorkspaceRole = 'owner' | 'admin' | 'operator' | 'viewer';
export type ActorKind = 'human' | 'bot_actor';
export type GrantCapabilityScope = 'command' | 'tool' | 'connector_egress' | 'memory_write';
export type GrantAskMode = 'off' | 'on_miss' | 'always';

export interface ResolvedActorContext {
  owner_ref: string;        // 向后兼容旧单人调用方
  workspace_ref: string;
  user_ref: string;
  actor_id: string;
  actor_kind: ActorKind;
  workspace_role: WorkspaceRole;
  caller_depth: number;     // >0 时触发 top_level_only 阻断
  device_locked: boolean;
}
```

**桌面首启向后兼容**：控制面启动迁移检查若当前 `owner_ref` 尚无 `workspaces` 记录，自动以幂等事务创建 `ws_personal_${hash}`（`mode: 'personal'`）并将该 `owner_ref` 与本地已配对设备绑定为 `role: 'owner'`。

---

## 3. Pre-Flight 预算预扣、多 Provider 配额与哈希链审计导出（`W17-2`）

### 3.1 四级 Pre-Flight Reserve-Commit-Release 时序

在 `server/src/usage/`、`server/src/routines/budgets.ts` 与 `server/src/gateway/budget.ts` 之间收敛单一持久化预扣账本（依托扩展后的 `assistant_budget_reservations` 表增加 `workspace_ref`、`scope_kind: 'workspace' | 'user' | 'team' | 'bot'`、`scope_ref` 索引），消除并发 DAG 扇出超支与重启丢账问题：

```mermaid
sequenceDiagram
    participant C as Run / DAG 调度器
    participant B as PreFlightBudgetLedger (DB 事务)
    participant G as ModelGateway (server/src/gateway)
    participant P as 上游 LLM / CLI 节点
    participant A as HashChainAuditService (server/src/audit)

    C->>B: reserve(workspace, user, team, bot, est_minor)
    alt 任一层级超出硬上限 (committed + est > hard_limit)
        B-->>C: 拒绝 (429 / budget_hard_limit_exceeded)
        B->>A: append('budget.reserve_denied', details)
    else 命中软上限 (>= warn_ratio) 或在额度内
        B-->>C: 返回 reservation_ref (若达软上限附带 warning 信号)
        C->>G: reserveCall(reservation_ref, call_est)
        G->>P: 发起上游调用
        alt 上游返回使用量与速率响应头
            P-->>G: usage + x-ratelimit-* / anthropic-ratelimit-*
            G->>B: settleCall(reservation_ref, actual_minor) + ingestHeaderQuota(source='header')
        else 上游中断 / 无 usage 字段
            P-->>G: usage 缺失 (未知不归零)
            G->>B: settleCall(reservation_ref, undefined) -> 转入 held_unknown_minor (reconcile_required=1)
        end
        C->>B: release(reservation_ref) (未耗尽余额退回额度池; unknown 保持冻结直至对账)
        B->>A: append('budget.settled', reservation_ref, spent, held_unknown)
    end
```

### 3.2 多 Provider 配额采集（Go `lares-node` + Gateway 响应头）

1. **`node/internal/quota/quota.go` 扩展**：在保留 `readCodex(filepath.Join(home, ".codex", "sessions"), hostname)` 基础上，新增只读本机 CLI 会话与限流日志采集器（严格不返回令牌/邮箱，遵守 `node/internal/quota/quota.go:1` 隐私约束）：
   - `readClaude(filepath.Join(home, ".claude"), hostname)` -> `Provider: "anthropic"`, `AccountLabel: "claude@" + hostname`
   - `readPi(filepath.Join(home, ".pi"), hostname)` -> `Provider: "pi"`, `AccountLabel: "pi@" + hostname`
   - `readGemini(filepath.Join(home, ".gemini"), hostname)` -> `Provider: "google"`, `AccountLabel: "gemini@" + hostname`
   所有采集结果复用现有 `proto.QuotaAccount` / `proto.QuotaWindow`（`node/internal/proto/proto.go:149-160`），`Kind` 使用 `'burst_5h' | 'daily' | 'weekly' | 'monthly' | 'credits'`，`Source` 标记为 `'measured'`；单文件损坏或无目录时静默跳过，不阻塞其余 Provider。
2. **Gateway 响应头实时配额提取**：在 `server/src/gateway/`（配套 `usage-parse.ts`）新增 `parseRateLimitHeaders(provider, headers)`，提取 OpenAI（`x-ratelimit-remaining-requests` / `x-ratelimit-remaining-tokens` / `x-ratelimit-reset-*`）、Anthropic（`anthropic-ratelimit-requests-remaining` / `anthropic-ratelimit-tokens-remaining`）、Google 与 BYOK 兼容网关头信息，输出 `source: 'header'` 的 `QuotaWindow` 写入 `FleetHub` 与 `/usage` 聚合视图。

### 3.3 哈希链不可篡改审计与脱敏导出（`server/src/audit/ [NEW]`）

为 `server/src/db/schema.ts:300-313` 的 `assistant_audit_entries` 增量新增三列（带兼容默认值，老记录 `seq = 0`）：
- `seq: bigint('seq', { mode: 'number' }).notNull().default(0)`（按 `owner_ref`/`workspace_ref` 单调递增）
- `prevHash: text('prev_hash').notNull().default('')`（首条为 64 个 `'0'` 组成的创世摘要）
- `entryHash: text('entry_hash').notNull().default('')`

哈希计算规范：
```text
canonical_payload = JSON.stringify({
  seq, workspace_ref, owner_ref, audit_id, event_type,
  aggregate_kind, aggregate_ref, actor_json, summary, outcome, detail_json, created_at_iso
}) // 按固定键序确定性序列化
entry_hash = "sha256:" + sha256_hex(prev_hash + "\n" + canonical_payload)
```

新建 `server/src/audit/ [NEW]`：
- `AuditChainStore`：串行化追加写与冷启动对账，提供 `verifyChain(workspaceRef)` 返回 `{ verified: boolean, checked_count: number, broken_at_seq?: number, head_hash: string }`。
- 路由 `GET /v1/audit`（`http/server.ts:821-836`）保留既有过滤参数并返回 `chain_status` 摘要；新增 `GET /v1/audit/export?format=jsonl|csv&since=...&until=...`，在导出前强制经过统一脱敏器（剥离 Bearer/API Key/Cookie/密码字段与宿主机绝对路径），在 `/system?section=stats`（`apps/web/src/pages/audit/` & `apps/web/src/pages/system/`）提供链完整性状态徽标与一键下载。

---

## 4. 类型化 DAG 委派、`DelegationPacket`、`TriageIntake` 与 5s/10s SLA（`W17-3`）

### 4.1 `TeamRunGraph` 与 `DelegationPacket` 上下文隔离

解除 `server/src/teams/constants.ts:4-5` 硬编码 `MAX_SUBAGENT_DEPTH = 2`，改由团队策略 `TeamDelegationPolicy` 控制全局深度上限（默认 3，可配 1..6）与单层扇出上限（默认 8）：

```typescript
export type DelegationRuntimeKind = 'bot_llm' | 'byoa_acp' | 'herdr_terminal';

export interface TeamRunNode {
  node_id: string;
  capability_tags: string[];         // 如 ['research', 'compliance_check', 'synthesis']
  runtime_kind: DelegationRuntimeKind;
  target_ref: string;
  depends_on: string[];              // 构成 DAG 边；提交时执行拓扑排序 + 环路检测
  can_delegate: boolean;             // 叶子节点必须为 false
}

export interface TeamRunGraph {
  graph_ref: string;
  team_ref: string;
  max_depth: number;
  max_fanout: number;
  nodes: TeamRunNode[];
}

export interface DelegationPacket {
  schema: 'lares.delegation_packet.v1';
  packet_ref: string;
  parent_run_ref: string;
  depth: number;
  goal: string;
  scoped_context_refs: string[];     // 仅允许通过 ACL 校验的 lares://asset/<ref>
  expected_output_schema: Record<string, unknown>;
  budget_slice: {
    reservation_ref: string;
    max_minor: number;
    currency: string;
  };
  can_delegate: boolean;
}
```

**隔离约束**：`subagents/` 派发前必须剥离父会话完整对话历史、未在 `scoped_context_refs` 列明的记忆与无关连接器凭据；`can_delegate === false` 的叶子节点调用 `spawnSubagent` 时一律返回 `403 forbidden`（`leaf_delegation_forbidden`）。

### 4.2 `TriageIntake` 状态机（`server/src/triage/ [NEW]`）

新建 `server/src/triage/ [NEW]` 并将原 `server/src/triage.ts:1-114` 保留为兼容导出门面（服务 `cli.ts`/`mcp.ts`/`persistence.ts`/`core.ts`）。所有外部 IM、Webhook 与非 `no_agent` 自动触发请求在进入活跃执行泳道前先进入 `triage_intakes` 表：

```mermaid
stateDiagram-v2
    [*] --> pending_triage: 外部 IM / Webhook / Trigger 到达
    pending_triage --> accepted: 命中自动分诊规则 或 人类在 /inbox 批准接单
    pending_triage --> snoozed: 推迟至 snoozed_until
    pending_triage --> declined: 人类/策略拒绝
    pending_triage --> duplicate: 命中幂等键/相似指纹合并至既有目标
    snoozed --> pending_triage: 到达 snoozed_until 或新活动打断
    accepted --> [*]: 派生 Run / TeamRunGraph
    declined --> [*]
    duplicate --> [*]
```

> **规范枚举对齐**：严格使用 `pending_triage | accepted | snoozed | declined | duplicate` 作为唯一真源字面量（输入兼容层将历史草稿字面量 `untriaged` 归一至 `pending_triage`、`merged_duplicate` 归一至 `duplicate`，出站响应统一返回规范枚举）。

### 4.3 5s ACK / 10s Heartbeat SLA 状态机

在 `server/src/fleet/`（`node-link.ts` / `service.ts`）与 Wave 16 待建的 `server/src/subagents/` 统一落盘超时守护：

```mermaid
stateDiagram-v2
    [*] --> dispatched: 发送 DelegationPacket / 节点指令\n启动 5s ACK 定时器
    dispatched --> acked: <= 5000ms 收到 ACK\n启动 10s Heartbeat 看门狗
    dispatched --> unknown: > 5000ms 未收到 ACK\n标记 reconcile_required=1
    acked --> acked: <= 10000ms 收到心跳/进度事件\n重置看门狗
    acked --> unknown: > 10000ms 心跳静默\n标记 reconcile_required=1
    acked --> completed: 收到终态回执与 ExecutionReceipt
    acked --> failed: 收到显式失败回执
    unknown --> completed: 只读 reconcile 对账确认 effect_confirmed
    unknown --> failed: 只读 reconcile 对账确认 no_effect_proven
    unknown --> unknown: 对账仍不足 (insufficient)\n维持 unknown，禁止盲重跑
    completed --> [*]
    failed --> [*]
```

---

## 5. 统一资产与记忆治理（`W17-4a` & `W17-4b`）

### 5.1 `AssetAndMemoryService` 与 `/memory approval` 状态机

在 `W15B-2` 待建的 `packages/contracts/src/asset-registry.ts`（`lares.asset_registry.v1`：8 类 `UNIFIED_ASSET_KINDS`、`ASSET_LIFECYCLE_STATES`、`ASSET_VISIBILITY_SCOPES`、`AssetAclGrant`、`AssetVersionSnapshot`、`AssetRegistryEntry`）基础上，Wave 17 在服务端创建 `AssetAndMemoryService` 统一聚合 `server/src/memory/`、`server/src/assets-hub/`、`server/src/skills/`、`server/src/prompts/`、`server/src/artifacts.ts` 与 `server/src/office-bridge.ts:201-225`（各旧模块保留兼容重导出门面以保持 14 个次级调用方零回归），并落盘 `asset_versions`、`asset_acl_grants` 与 `memory_proposals` 三张 Drizzle 表：

```mermaid
stateDiagram-v2
    [*] --> draft: Agent 产出 / 用户草拟
    draft --> pending_memory_proposal: /memory approval on 且来源为外部 IM/网页/子代理
    draft --> active: 受信任人工确认或 /memory approval off
    pending_memory_proposal --> active: 人类在 /inbox 或 /assets Diff 审阅通过\n生成 AssetVersionSnapshot + approval_receipt_ref
    pending_memory_proposal --> rejected: 人类在 Diff 审阅拒绝\n写入审计链，不污染主记忆
    active --> active: 内容更新或一键回滚\n追加不可变 AssetVersionSnapshot (version_number + 1)
    active --> deprecated: 新版本替代或人工弃用\n(旧引用只读解析，禁止新绑定)
    deprecated --> active: 重新启用 (生成新版本快照)
    deprecated --> archived: 软归档保留血缘\n(退出 @ 补全检索)
    rejected --> [*]
    archived --> [*]
```

### 5.2 `POST /v1/assets/resolve` Fail-Closed ACL 与八前缀对齐

- `server/src/assets-hub/uri-resolver.ts:38` 将 `BARE_OPAQUE_REF_RE` 从 `/^(?:art|ast)_[A-Za-z0-9_-]{3,80}$/` 扩展对齐为 `/^(?:art|ast|skl|mem|app|tpl|preset|cpk)_[A-Za-z0-9_-]{3,80}$/`（并支持解析 `@<version_id>` 锚点）。
- `POST /v1/assets/resolve`（`server/src/http/server.ts:730-747`）执行三重校验：
  1. 设备锁检查（`deviceLocked === true` 时私密与受限资产返回 `status: 'locked'`，剥离正文/摘要/缩略图）；
  2. `Workspace` 与 `asset_acl_grants` 校验（核验调用方 `user_ref`/`bot_ref`/`team_ref` 是否拥有 `read` 或 `use` 权限，拒绝时返回 `status: 'denied', error_code: 'permission_denied'`，绝不透传正文）；
  3. 宿主机路径剥离（严格经过 `FORBIDDEN_HOST_PATH_KEYS` 与敏感路径黑名单脱敏）。

### 5.3 `packages/client-core/src/asset*.ts` 7 文件合并与前端收敛（`W17-4a` -> `W17-4b`）

1. **`client-core` 收敛（`W17-4a`）**：将 `packages/client-core/src/` 中分散的 7 个文件（`assets.ts`、`asset-boards.ts`、`asset-color.ts`、`asset-library.ts`、`asset-piles.ts`、`asset-spatial.ts`、`asset-undo.ts`）整合为清晰的分域模块导出入口（保留 `packages/client-core/src/index.ts:36-62,1259` 全部既有公共符号向后兼容），并同步更新 `@pa/api-client`（新增 `AssetGovernanceTransport` / `MemoryProposalsTransport`）与 `@pa/api-mocks`（新增 `memory_approval` 审阅队列及 ACL 拒绝 Mock 场景）。
2. **Web 前端收口（`W17-4b`）**：
   - 彻底改造 `apps/web/src/pages/bots/MemorySkillStudio.tsx`（消除 `:210,215,323,363,388,412,439,463` 共 8 处裸 `fetch()`，全量切入 `@pa/api-client`），并在 `BotsPage.tsx:96,1382` 保留指向 `/assets?tab=knowledge&kind=memory` 的薄快捷入口；
   - 收敛 `apps/web/src/pages/system/SkillAssets.tsx`（同步 `SystemPage.tsx:17,339`）与 `apps/web/src/components/office/MemoryVaultPanel.tsx` 至 `/assets?tab=knowledge` 统一组件（`apps/web/src/pages/library/`），配合只读文本/结构化 Diff 审阅器与版本回滚控件（严禁引入 Monaco/CodeMirror/TipTap）；
   - 在 `/inbox`（`apps/web/src/components/inbox/`）挂载 `pending_memory_proposal` 审批卡片与 Standing-Grant 快速吊销动作，全量通过 `node scripts/check-ui-selectors.mjs`。

---

## 6. 失败恢复、降级矩阵与 `AGENTS.md` 合规边界

| 故障/风险场景 | 检测点 | 强制恢复与降级行为 | 不变量保障 |
| --- | --- | --- | --- |
| 多租户跨区或角色越权访问 | `http/auth.ts` RBAC 中间件 | 立即中断请求，返回 `403 forbidden` 并写审计链；单人桌面首启自动绑定 `ws_personal` | Fail-Closed，绝不降级放行 |
| 子 Agent 或 Herdr 插件尝试写入常驻授权 | `approvals/` `top_level_only` 守卫 | 返回 `403 top_level_only_violation`，仅允许向上冒泡至人类根收件箱 | 禁止权限提升 |
| 设备进入锁屏态（`deviceLocked`） | `core.ts:944` 状态位 | 所有活跃 `assistant_approval_grants` 运行时强退为 `ask_mode: 'always'`；`/v1/assets/resolve` 返回 `locked` | 锁屏零绕过 |
| 上游响应缺失 token/cost 或 5s/10s SLA 超时 | `gateway/budget.ts` / `FleetHub` SLA 看门狗 | 费用转入 `held_unknown_minor`（`reconcile_required=1`），Run 状态转为 `unknown`，仅触发只读 `reconcile` | 未知不归零、严禁盲重跑 |
| 单 Provider 本地配额文件损坏或缺失 | `node/internal/quota/quota.go` | 跳过该 Provider 并返回其余健康 Provider 配额；空列表正常返回 `[]` | 单点损坏不阻塞节点心跳 |
| 审计哈希链校验发现断链 | `audit/` `verifyChain` | 返回 `verified: false` 与 `broken_at_seq`，前端与导出包显式告警，禁止静默篡改或重建历史哈希 | 防篡改可验证 |
| 外部 IM/网页触发高风险记忆写入 | `AssetAndMemoryService` `/memory approval` | 在 `approval=on` 时截获为 `pending_memory_proposal` 等待人工 Diff 批准；`approval=off` 回退记录来源审计 | 防记忆投毒 |
| Go 构建与单元测试执行 | CI / 本地门禁 | 仅允许 `CGO_ENABLED=0 go test -count=1 ./... && go vet ./...`；严禁启用 Go race 检测 | 遵守 `AGENTS.md` #1 |
| Git 提交暂存路径检查 | `scripts/check-staged.mjs` | 严格按 `W17-1`..`W17-4b` 五个独立子 PR 声明 `LARES_WRITE_SCOPE` 且每次暂存 `<= 50` 路径 | 遵守 `AGENTS.md` #8 |
