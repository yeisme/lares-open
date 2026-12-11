# Lares Wave 17 生产级治理支柱方案 v1

## Why

在 `origin/develop@a2afc3a` 基线（含 PR #76 架构基线及 PR #77–#79 Wave 14 首批落地成果）上，Lares 在 Wave 15 收尾 P0/P1、Wave 16 收敛控制面四条核心脊柱（非 Git `RunKernel`、`TriggerDispatcher`、`ChannelGateway`、`AgentTeam` + `core.ts` 拆分）后，仍缺少面向多成员生产运营的四项通用 Agent 治理支柱：

1. **多租户鉴权与常驻授权缺失**：`server/src/http/auth.ts:118-119` 在 `proxy` 模式下仅校验单一 `PA_OWNER_REF`（不匹配即抛 `404`），`server/src/auth/schema.ts:3-21` 仅有 `authOwners`/`authDevices`/`authPairingCodes`；数据库缺少 `workspaces`、`workspace_members`、`actor_identities`、`resource_acls` 与 `assistant_approval_grants`，缺少 `top_level_only` 提权守卫与 `deviceLocked`（`server/src/core.ts:944`）强制降级，`/system` 与 `/inbox` 缺乏常驻授权吊销台账。
2. **Pre-Flight 预算预扣、多 Provider 配额与不可篡改审计缺失**：`server/src/gateway/budget.ts:25`（`GatewayBudgetLedger`）仅以内存 `Map` 按 `bot_ref`+`day` 记账，未与 `server/src/routines/budgets.ts:64`（`BudgetStore`）/ `:147`（`BudgetService`）及 `server/src/db/schema.ts:408`（`assistantBudgetReservations`）打通形成跨 `workspace / user / team / bot` 四级原子并发扇出预扣；`node/internal/quota/quota.go:18-24` 仅扫描 `.codex/sessions`，`server/src/gateway/usage-parse.ts:22` 仅解析响应体 JSON/SSE，尚未解析上游速率响应头（`source: 'header'`）；`assistantAuditEntries`（`server/src/db/schema.ts:300-313`）缺少 `seq`/`prev_hash`/`entry_hash` 防篡改链，且 `server/src/agents-audit.ts:491` 仍读内存事件，缺少独立 `server/src/audit/ [NEW]` 与 `/v1/audit/export` 脱敏导出。
3. **DAG 委派隔离、Triage 准入与 5s/10s SLA 缺失**：`server/src/teams/constants.ts:4-5` 将子代理深度硬编码限制在 `MAX_SUBAGENT_DEPTH = 1` / `MAX_SUBAGENT_DEPTH_CEILING = 2`；缺少基于 `capability_tags` 的类型化 DAG 路由与结构化隔离交接包 `DelegationPacket`；外部 IM/Webhook/触发器进入 `/inbox` 缺乏 `TriageIntake` 准入防洪闸门（`server/src/triage.ts:1-114` 仅实现 settle/snooze 计算，尚无独立 `server/src/triage/ [NEW]` 持久化入队模块）；`FleetHub` 与子代理运行时缺少 5 秒 ACK / 10 秒 Heartbeat 超时自动转 `unknown`（`reconcile_required`）机制。
4. **资产/记忆统一治理与 `/memory approval` 写闸门缺失**：资产能力分散于 `server/src/memory/`、`server/src/assets-hub/`、`server/src/skills/`、`server/src/prompts/`、`server/src/artifacts.ts` 与 `server/src/office-bridge.ts:201-225`；缺少 `lares.asset_registry.v1` 统一生命周期、`AssetVersionSnapshot` 不可变快照与回滚、`POST /v1/assets/resolve`（`server/src/http/server.ts:730-747`）ACL 校验与 `uri-resolver.ts:38` `BARE_OPAQUE_REF_RE` 八前缀对齐；缺少 `/memory approval on | off` 写入拦截队列；`packages/client-core/src/asset*.ts` 7 个分散文件尚未收敛，且 `apps/web/src/pages/bots/MemorySkillStudio.tsx:210,215,323,363,388,412,439,463` 存在 8 处绕过 `@pa/api-client` 的裸 `fetch()` 调用，并与 `MemoryVaultPanel.tsx`、`SkillAssets.tsx` 割裂。

## What Changes

本提案冻结并编排 **Wave 17（P3 生产级治理支柱）** 全部 4 项能力与 5 个严格受控子 PR（`W17-1`、`W17-2`、`W17-3`、`W17-4a`、`W17-4b`）：

- **`workspace-rbac-and-grants`（对应 `W17-1`）**：新增 `workspaces`、`workspace_members`、`actor_identities`、`resource_acls`、`assistant_approval_grants` 五张 PGlite/PostgreSQL 同构 Drizzle 表；升级 `server/src/http/auth.ts` 与 `http/server.ts` 接入 Workspace RBAC `403` 中间件（桌面首启兼容自动生成个人 Workspace 与 `owner` 绑定）；在 `server/src/approvals/` 落地 `top_level_only` 防提权守卫与 `deviceLocked -> ask_mode: 'always'` 强制降级；在 `/system` 与 `/inbox` 交付常驻授权吊销台账。
- **`preflight-budget-quota-audit`（对应 `W17-2`）**：统一 `server/src/usage/`、`routines/budgets.ts` 与 `gateway/budget.ts` 实现 `workspace / user / team / bot` 四级原子 Pre-Flight Reserve-Commit-Release 预扣账本；扩展 `node/internal/quota/quota.go` 支持 Claude / Pi / Gemini / Codex 本地采集，在 `server/src/gateway/` 采集上游速率响应头（`source: 'header'`）；新建 `server/src/audit/ [NEW]` 为 `assistant_audit_entries` 写入单调 `seq`、`prev_hash`、`entry_hash`，升级 `GET /v1/audit` 并在 `/system?section=stats` 提供脱敏 `JSONL` / `CSV` `/v1/audit/export` 导出与链校验。
- **`dag-delegation-triage-sla`（对应 `W17-3`）**：升级 `server/src/teams/` 与 `server/src/subagents/` 支持基于 `capability_tags` 的类型化 `TeamRunGraph` DAG、可配置深度/扇出上限、环路守卫与跨运行时混编（`bot_llm | byoa_acp | herdr_terminal`）；强制 `DelegationPacket` 最小隔离交接（禁止透传父会话全量历史与无关凭据，叶子节点禁派生）；新建 `server/src/triage/ [NEW]`（保留 `server/src/triage.ts` 兼容门面）实现 `TriageIntake` 准入状态机（`pending_triage | accepted | snoozed | declined | duplicate`）；在 `FleetHub` 与子代理运行时执行 5s ACK / 10s Heartbeat SLA，超时转 `unknown`（`reconcile_required`）绝不盲重跑。
- **`unified-asset-memory-governance`（对应 `W17-4a`、`W17-4b`）**：构建 `AssetAndMemoryService` 统一 `memory/`、`assets-hub/`、`skills/`、`prompts/`、`artifacts.ts`、`office-bridge.ts:201-225`（在旧模块保留向后兼容导出门面）；落地 `lares.asset_registry.v1` 生命周期、`AssetVersionSnapshot` 不可变版本/Diff/回滚、`asset_acl_grants` 与 `/memory approval on | off` 写闸门（`memory_proposals`）；升级 `POST /v1/assets/resolve` Fail-Closed ACL 校验与 `uri-resolver.ts:38` 八前缀对齐；合并 `packages/client-core/src/asset*.ts` 7 文件并补齐 `@pa/contracts`/`@pa/api-client`/`@pa/api-mocks`；前端收敛 `/assets?tab=knowledge&kind=memory`、`/inbox` 提案 Diff 审阅、`MemoryVaultPanel`、`MemorySkillStudio`（零裸 `fetch()`）与 `SkillAssets`。

| 受影响契约/模块面 | 演进分类 | 说明 |
| --- | --- | --- |
| DB 表 `workspaces`、`workspace_members`、`actor_identities`、`resource_acls`、`assistant_approval_grants`、`asset_versions`、`asset_acl_grants`、`memory_proposals`、`triage_intakes` | additive | 纯增量建表（PGlite/PostgreSQL 同构），回滚不删表 |
| `assistant_audit_entries` 与 `assistant_budget_reservations` 扩展列 | additive | 可空/带默认值增量列（`seq`、`prev_hash`、`entry_hash`、`scope_kind`、`scope_ref`） |
| 多租户 Workspace RBAC `403` 中间件 | additive（opt-in multi-user） | 桌面单人模式首启自动绑定默认个人 Workspace + `owner`，不破坏既有单人会话 |
| `GET /v1/audit`、`GET /v1/audit/export`、`/v1/triage/*`、`/v1/assets/resolve`、`/v1/memory/proposals*` | additive | 新增接口与增量扩展字段，既有消费者零破坏 |
| `packages/client-core/src/asset*.ts` 合并与 `@pa/api-client` Memory/Governance Transport | additive | 保持 `packages/client-core/src/index.ts` 原公共符号导出兼容 |

## Compatibility & Rollback

`breaking_surfaces: []`。所有既有单人桌面会话、Wave 15/16 控制面路由与 `@pa/contracts` 公共符号保持向后兼容：

- **单人桌面兼容**：未显式启用多租户时，控制面首启自动种子化 `ws_personal` 默认工作区并将当前 `PA_OWNER_REF` 或本机已配对设备绑定为 `owner`；`PA_AUTH_MODE=dev_owner` 仅在非生产环境生效。
- **兼容门面保留**：`server/src/triage.ts`（`cli.ts`/`mcp.ts`/`persistence.ts`/`core.ts` 调用）、`server/src/memory/`、`server/src/assets-hub/`、`server/src/skills/`、`server/src/prompts/`、`server/src/artifacts.ts` 与 `server/src/office-bridge.ts` 保留薄重导出门面，保障既有次级调用方零编译回归。
- **分级回滚开关**：
  - `W17-1`：通过配置开关退回单 Workspace 默认 `owner` 解析，保留新增 RBAC/Grant 账本表不删库。
  - `W17-2`：保留 `GatewayBudgetLedger` / `BudgetService` 兼容接口；`assistant_audit_entries` 仅跳过严格链校验而不破坏既有写入；`quota.go` 单 provider 采集失败自动跳过而不影响其余 provider 与节点运行。
  - `W17-3`：可通过团队策略恢复 `max_depth = 2` 与关闭外部触发器 `TriageIntake` 队列拦截（直通默认审批收件箱）。
  - `W17-4a/4b`：支持按 Workspace/Bot 执行 `/memory approval off` 关闭写入提案拦截（仅保留显式高危审批），保留 `asset_versions`/`memory_proposals` 表与历史快照只读可查。

## Dependencies

- **Wave 15B 前置（`lares-wave15-closeout-and-herdr-bridge-v1`）**：
  - `W15B-2` 创建的 `packages/contracts/src/asset-registry.ts [NEW]`（`lares.asset_registry.v1` 契约）及 `asset-uri.ts` 八前缀 `ASSET_REF_RE` 扩展（供 `W17-4a` 直接复用与持久化落地）。
- **Wave 16 前置（`lares-control-plane-convergence-v1`）**：
  - `W16-1`：非 Git `RunKernel`（`ExecutionLease`、`VerificationStrategy`、`RunCheckpointStore`、`HerdrReconcilePort`）；
  - `W16-2a / W16-2b`：`TriggerDispatcher` 统一触发器与 `/agents?view=automation`；
  - `W16-3`：`ChannelGateway` + `ConnectorRegistry` 与统一 `/inbox` 底座；
  - `W16-4a / W16-4b`：`core.ts` 拆分的 `server/src/goals/ [NEW]`、`server/src/runs/ [NEW]`、`server/src/subagents/ [NEW]`、`server/src/approvals/ [NEW]`，以及 `AgentTeam` + `GroupThread`（消除研发 4 席位硬编码）。

## Non-goals

- 不在本 change 中实施 Wave 18（P4）事项：不包含 `apps/mobile/` / `apps/mobile-native/` 移动端收敛、`dev-host`（`gitx` / `worktree` / `GitDiffPane` / `AcpTeamShowcaseMock`）外置、`commerce/` / `media/` / `scenarios/` / `OfficeScene` / `photos/` / `spatial/` 垂直隔离及 `App.tsx` 终态裁剪。
- 不得修改 `AGENTS.md` 硬性约束：严禁引入 Monaco、CodeMirror、xterm（`pages/fleet/` 既定懒加载豁免除外）、TipTap、Yjs、CopilotKit、TanStack、Redux、dnd-kit；严禁运行 Go race 检测（`-race`）；`lares-node` 维持零监听端口；严禁在资产 URI 或审计导出中泄漏宿主机绝对路径或明文密钥。
- 不在本 OpenSpec change 阶段直接修改业务代码；所有代码实现严格按 `tasks.md` 子 PR 边界分批合入。

## Owner and boundary

Owner 为 `agent/lares`。全部 Wave 17 实现严格映射到 5 个独立子 PR（`W17-1`、`W17-2`、`W17-3`、`W17-4a`、`W17-4b`），每个子 PR 提交前必须设置 `LARES_WRITE_SCOPE` 且满足 `scripts/check-staged.mjs` 单次暂存 `<= 50` 条路径上限：

| 子 PR | 对应能力与核心范围 | `LARES_WRITE_SCOPE` 前缀 | 预估路径数 | 前置依赖 |
| --- | --- | --- | --- | --- |
| **W17-1** | Workspace RBAC（`workspaces`/`workspace_members`/`actor_identities`/`resource_acls`）与 `assistant_approval_grants`（`top_level_only` + `deviceLocked` 降级 + `/system` & `/inbox` 台账）；依赖 Wave 16 `server/src/approvals/` | `server/src/auth,server/src/http/auth.ts,server/src/http/server.ts,server/src/approvals,server/src/db,server/tests,packages/contracts/src,packages/api-client/src,apps/web/src/pages/system,apps/web/src/components/inbox,apps/web/tests` | ~28 | Wave 16 (`W16-1..W16-4b`) |
| **W17-2** | Pre-Flight 四级原子预扣（`usage/` + `routines/budgets.ts` + `gateway/budget.ts`）、`node/internal/quota/quota.go` 多 Provider 采集 + 网关头配额、新建 `server/src/audit/ [NEW]` 哈希链 + `/v1/audit/export` | `server/src/usage,server/src/routines/budgets.ts,server/src/audit,server/src/gateway,server/src/http/server.ts,server/src/db,server/tests,node/internal/quota,apps/web/src/pages/audit,apps/web/src/pages/system,apps/web/tests` | ~24 | `W17-1` |
| **W17-3** | `TeamRunGraph` 类型化 DAG、`DelegationPacket` 隔离（依赖 Wave 16 `server/src/subagents/`）、新建 `server/src/triage/ [NEW]`（保留 `triage.ts` 兼容门面）实现 `TriageIntake`、5s ACK / 10s Heartbeat SLA -> `unknown`（`reconcile_required`） | `server/src/teams,server/src/triage,server/src/triage.ts,server/src/subagents,server/src/fleet,server/src/http/server.ts,server/src/db,server/tests,packages/contracts/src,packages/api-client/src,apps/web/src/components/inbox,apps/web/src/pages/agents,apps/web/tests` | ~30 | `W17-1`, `W17-2` |
| **W17-4a** | `AssetAndMemoryService` 统一后端、`/memory approval on\|off`、`AssetVersionSnapshot`、`POST /v1/assets/resolve` ACL + `uri-resolver.ts` 八前缀对齐、`packages/client-core/src/asset*.ts` 7 文件合并、`@pa/contracts`/`@pa/api-client`/`@pa/api-mocks`（依赖 `W15B-2` `asset-registry.ts`） | `server/src/memory,server/src/assets-hub,server/src/skills,server/src/prompts,server/src/artifacts.ts,server/src/office-bridge.ts,server/src/http/server.ts,server/src/http/asset-library-routes.ts,server/src/db,server/tests,packages/contracts/src,packages/client-core/src,packages/api-client/src,packages/api-mocks/src` | ~32 | `W15B-2`, `W17-1` |
| **W17-4b** | `/assets`（`tab=knowledge&kind=memory`）+ `/inbox` `/memory approval` Diff 审阅、收敛 `MemoryVaultPanel` + `MemorySkillStudio`（消除 8 处裸 `fetch`）+ `SkillAssets` 与 `BotsPage.tsx`/`SystemPage.tsx` 同步 | `apps/web/src/pages/library,apps/web/src/pages/bots/MemorySkillStudio.tsx,apps/web/src/pages/bots/BotsPage.tsx,apps/web/src/pages/system/SkillAssets.tsx,apps/web/src/pages/system/SystemPage.tsx,apps/web/src/components/office/MemoryVaultPanel.tsx,apps/web/src/components/inbox,apps/web/tests,docs/README.md,docs/architecture/lares-wave15-plus-production-plan.md` | ~18 | `W17-4a` |

> **基线 `[NEW]` 目录声明**（相对于 `origin/develop@a2afc3a`）：`server/src/audit/ [NEW]` 与 `server/src/triage/ [NEW]` 由 Wave 17 创建；`packages/contracts/src/asset-registry.ts` 由 Wave 15B（`W15B-2`）创建，`server/src/approvals/` 与 `server/src/subagents/` 由 Wave 16（`W16-4a`）创建，本提案仅在其上游落地后消费扩展。
