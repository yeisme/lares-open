status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Lares 后端下一步计划

> 审计日期：2026-11-21。本文是后端执行计划，不是 wish list。现状与缺口均基于当前仓库代码、测试和提交历史；没有 live/重启/并发实测证据的地方明确标为“需实测确认”。本计划只描述后端，不改代码。

## 1. 结论摘要

当前后端已经形成四条可用但尚未完全收口的链路：

1. **执行内核**：ReceiptGate、持久化 canonical run kernel、outbox/event/receipt/reconcile，以及 HTTP/CLI/MCP 适配层已经存在。
2. **插件扩展**：page slot 校验、权限过滤、`GET /v1/page-slots`、插件状态持久化和 owner-scoped 路由已经存在。
3. **团队与层级**：Agent Team 四个 additive 字段已投影；Run 的 `parent_run_ref` 真实存在；Herdr pane 的 `parent_agent_ref` 会从 terminal/run 关系推导，并对循环做诊断。
4. **队列与观测**：存在 FairQueue、InteractionLane、Bot/Team queue limits 和持久化 kernel queue，但它们不是同一个强制点；RunEventSpine 有 DB attach/persist，另有大量内存 projection 和 `store.events` 路径。

下一步不应再继续堆新的 UI surface 或新的 provider adapter。优先级应是：

- **P0：把并发/预算/队列的唯一裁决点和持久化恢复边界冻结并补证据。**
- **P1：完成插件重启恢复与鉴权矩阵的真实验收，并补 parent hierarchy 覆盖率测量。**
- **P2：统一 events_lost/reconcile 的 durable 事实与重启后的可继续性。**

## 2. 现状盘点

### 2.1 执行内核与三入口

| 能力 | 当前实现 | 证据 |
|---|---|---|
| Canonical run admission / transition | Run kernel 的 `KernelRunRepository.admit/transition` 做 owner 查询、revision CAS、状态转移并写事件；`withTransaction` 用同一 Drizzle transaction handle 创建 repositories | `server/src/run-kernel/db-adapter.ts:31-105`；提交 `65efbab`（durable canonical adapter）、`a3cd083`（durable atomic transactions） |
| Receipt / outbox / evidence / worktree ports | `KernelReceiptRepository`、`KernelOutboxRepository`、`KernelEvidenceRepository`、`KernelWorktreeLeasePort` 已实现，并使用 owner scope | `server/src/run-kernel/db-adapter.ts:150-260`；`server/src/run-kernel/ports.ts` |
| HTTP/CLI/MCP 复用 application contract | `server/src/application/adapters/http.ts`、`cli.ts`、`mcp.ts` 均从 application command/response 适配，不各自重做状态机 | `server/src/application/adapters/{http,cli,mcp}.ts`；`server/tests/application-cli-adapter.test.ts`、`application-mcp-adapter.test.ts` |
| Unknown / reconcile 语义 | `ReceiptGate.reconcile` 通过 `ReconcilePort.inspect` 产生 `effect_confirmed`、`insufficient`、`no_effect_proven` 等结果，unknown 不直接变成成功 | `server/src/run-kernel/receipt-gate.ts`、`server/src/application/reconcile.ts`；`server/tests/reconcile.test.ts`、`run-unknown-recovery.test.ts` |
| 事件与 outbox 事务 | canonical kernel 的 `transition` 在 CAS 成功后写 event；`withTransaction` 保证回调中的 run/event/outbox 使用同一 tx handle | `server/src/run-kernel/db-adapter.ts:77-105`、`server/src/run-kernel/db-adapter.ts:111-150`；提交 `a3cd083` |
| 生产 adapter rollout / approval / cancel | runtime registry、approval bridge、cancel escalation、env scrub、shadow rollback 均存在 | `server/src/runtime/{registry.ts,approval-bridge.ts,cancel.ts,env.ts,shadow.ts}`；`server/tests/runtime-adapter-contract.test.ts`、`runtime-cancel.test.ts`、`runtime-env-scrub.test.ts`；提交 `70fc9e4` |

**边界**：上表证明代码和局部测试存在，不证明每个 HTTP/CLI/MCP 路径都已连接同一个 durable repository，也不证明重启后所有内存 projection 都能恢复。后两项列为下一步验收。

### 2.2 页面插件契约与生命周期

| 能力 | 当前实现 | 证据 |
|---|---|---|
| page slot schema / icon / layout / block / sandbox 六类红线 | `validatePageSlot` 检查 page id/title/icon/nav group/kind/layout/permissions、declarative block 类型、sandbox 256 KiB 和外链/script src | `server/src/plugins/index.ts:101-153`；`server/tests/page-slots.test.ts`；提交 `34de1f7` |
| permissions 数据过滤 | `filterPageSlotData` 按 `PAGE_SLOT_FIELD_PERMISSIONS` 删除未授权字段，未知 permission 直接拒绝 | `server/src/plugins/index.ts:39-99`；`server/tests/page-plugin-permissions.test.ts:33-54`；提交 `09449f9` |
| page slot HTTP projection | 只取 owner scope 下 enabled plugins，重新验证 slot，检查 page/slot_ref 唯一性和全局 32 页配额 | `server/src/plugins/routes.ts:101-137`；`server/src/extensions/routes.ts:64-66` |
| 插件状态 transition | install、enable、disable、kill、rollback、fault 都更新 `state` 与 `revision`，并调用 `persistHook` | `server/src/plugins/index.ts:155-206` |
| 插件持久化 | `assistant_plugins` 表含 owner/plugin/version/tier/state/digest/manifest/revision；启动时 `OfficePersistenceBridge.attach` 读取并 `hydrateFromStorage`，transition 后 enqueue upsert | `server/src/db/schema.ts:249-264`；`server/src/db/migrate.ts:430-446`；`server/src/office-persistence.ts:309-380` |
| owner scope / auth | HTTP server 先 `resolveOwner(request)`，再把解析出的 owner 传给 `dispatchExtensionRoutes`；page slots 调用 `listPageSlots(control, owner)` | `server/src/http/server.ts:188,833`；`server/src/extensions/routes.ts:60-66`；`server/src/http/auth.ts:88-155` |

### 2.3 Team 与 parent hierarchy

| 能力 | 当前实现 | 证据 |
|---|---|---|
| Team projection 四字段 | `TeamService.project` 保留 `capabilities` / `max_concurrent_runs` / `dependencies` / `handoffs` 的 undefined/null/数组语义，并合并 seeded projection | `server/src/teams/service.ts:55-103`；`server/tests/team-contracts.test.ts`；提交 `b25c085` / `6f54e3e` |
| Team owner scope | `TeamService.require` 强制 `team.owner_ref === owner`，否则统一 404；routes 所有 team 操作接收已解析 owner | `server/src/teams/service.ts:106-114`；`server/src/teams/routes.ts:10-80`；`server/tests/agent-teams.test.ts:213` |
| Run parent-child | child admission 需要 parent Run 存在、同 owner 且处于 active/approval 状态，写入 `parent_run_ref`；parent terminal 后不再派生 | `server/src/core.ts:4561-4697`；`server/tests/agent-teams.test.ts:121-130` |
| Herdr parent projection | `herdrParentProjection` 通过 pane 的 terminal → run → `parent_run_ref` → parent terminal → parent agent 推导；无可靠关系时返回 undefined，显式 top-level 返回 null | `server/src/core.ts:4842-4871`；`server/src/core.ts:4880-4900`；`server/tests/herdr-hierarchy.test.ts:31-59`；提交 `64d7664` |
| Cycle handling | 检测 visited terminal，循环边不投影 parent，附 `labels.herdr.hierarchy_diagnostic = parent_cycle` | `server/src/core.ts:4860-4868`、`4888-4895`；`server/tests/herdr-hierarchy.test.ts:47-59` |

### 2.4 队列、并发与预算

| 层 | 当前判定 | 证据 |
|---|---|---|
| FairQueue | 内存公平队列按 global/owner/team/runtime quota、maxItems、maxQueuedItems 做 admission；unknown 继续占 reservation | `server/src/runtime/fair-queue.ts:1-14`、`120-220`；`server/tests/fair-queue.test.ts` |
| InteractionLane | 单 lane single-flight；unknown 将 lane 置 blocked，必须显式 `recover`，不能隐式重放 | `server/src/runtime/interaction-lane.ts:100-205`；`server/tests/interaction-lane-wiring.test.ts` |
| Bot queue limits | Bot concurrency、owner global cap、queue limit 在 `botCapacity` / `botMustWait` / `queue service` 计算；active 状态包含 accepted/running/waiting_approval/unknown/reconcile_required | `server/src/queue/limits.ts:1-70`；`server/src/queue/assign.ts:20-32`；`server/src/queue/service.ts:20-70` |
| Durable queue | `assistant_queue_items` 有 status/priority/lease/fencing/attempt/dedupe 字段；`claimNextQueueItem` 是纯 helper，生产 durable claim 由 RuntimeRepository adapter 负责 | `server/src/db/schema.ts:173-218`；`server/src/db/queue-repository.ts:1-180`；`server/src/core.ts:128-157,2079` 的 `RuntimeRepositoryLike.claimQueueItem` |
| Team policy | Team policy 校验 max concurrency/max queue/budget/approval ceiling/depth；usage projection 从 store.runs 汇总 active/queued/budget reserved | `server/src/teams/service.ts:55-103`、`normalizePolicy`；`server/tests/agent-teams.test.ts` |

**现状结论**：并发/预算不是单点裁决。至少存在 FairQueue、InteractionLane、Bot queue limits、Team policy、RuntimeRepository durable queue 五个层次；它们各自保护不同边界，但代码证据没有证明这些边界共享同一 reservation/lease ledger。下一步必须先冻结“Admission 唯一裁决、projection 只读”的职责，而不是再添加第六处检查。

### 2.5 观测性与 reconcile

| 能力 | 当前实现 | 证据 |
|---|---|---|
| event spine dedupe / layer merge | `RunEventSpine` 以内存 `events` map 按 owner+dedupe key 去重，source rank 做层级覆盖，支持 transcript backfill 15 分钟窗口 | `server/src/spine/run-events.ts:190-222`、`263-333`；`server/tests/run-event-spine.test.ts` |
| event persistence | 有 `attach(db)` 读取 `assistant_run_events` 和 blobs，`persist()` 异步 enqueue Drizzle upsert；`settle()` 等待 pending writes | `server/src/spine/run-events.ts:211-257`；`server/src/db/schema.ts` 的 assistant run event tables |
| gap / reconnect | `gap()` 写 `observability.gap`，`closeGap()` 更新内存事件并 persist；Herdr disconnect 不直接改变 Run status | `server/src/spine/run-events.ts:294-312`；`server/src/core.ts:4703-4725`；`server/tests/run-event-spine.test.ts:63-80` |
| events_lost | Herdr sequence jump/terminal missing 会把 pane 置 `events_lost`，并产生 `herdr.events_lost`；后续状态恢复可清除 flag | `server/src/core.ts:2161`、`4223-4268`、`6225-6243`；`server/tests/herdr-core.test.ts:97-137` |
| durable canonical reconcile | canonical kernel 把 `reconcile_required`、evidence、receipt、outbox 写入 durable tables，并用 transaction/CAS/fencing | `server/src/run-kernel/db-adapter.ts:31-150`；`server/tests/run-rollback.test.ts`、`postgres-restart-recovery.integration.test.ts` |
| restart continuation | `main.ts` 明确调用 `control.runEvents.attach(opened.db, owner)`；但 `RunEventSpine` 的 write is asynchronous and `store`/pane/event projection 仍是内存层 | `server/src/main.ts:82`；`server/src/spine/run-events.ts:211-257`；`server/src/core.ts:1196` |

**现状结论**：canonical Run kernel 的 reconcile 事实已有 durable 路径；普通 `RunEventSpine` gap/events_lost 投影同时依赖内存 map 和异步 persistence。代码证明“可 attach”，但没有证明所有生产启动路径都会在第一条事件前完成 attach、没有丢 pending writes，也没有证明 pane 的 `events_lost` 状态重启后由 durable source 恢复。因此“重启后能否续上”目前是**需实测确认**，不能写成已完成。

### 2.6 鉴权与 owner scope 覆盖

| 表面 | 当前证据 | 判定 |
|---|---|---|
| `/v1/page-slots` | `dispatchExtensionRoutes` 接收 server 已解析的 owner；`listPageSlots` 只读取 `listPlugins(owner)`；plugin permission projection 再按 manifest permissions 过滤 | owner scope + permissions 已有代码证据；缺少一条专门的 page-slots 跨 owner HTTP 回归测试时，完整覆盖仍需补测 |
| `/v1/plugins*` / plugin actions | `getPlugin/listPlugins/installPlugin/transitionPlugin` 均传 owner；`PluginHost.get` 使用 `${owner}:${id}`；`TeamService.require` 同样 owner check | owner scope 已有代码证据，HTTP 跨 owner 组合覆盖需实测确认 |
| `/v1/agent-teams*` | `resolveOwner` 后所有 routes 传 owner；`TeamService.require` 不匹配返回 404 | owner scope 已有 unit/HTTP 证据：`server/tests/agent-teams.test.ts:213` |
| `/v1/ui/events` / SSE | listener 只发送 `evt.correlation.owner_ref === owner` 或 owner 可读 goal 的事件；cursor replay 使用 `eventsSince(owner, cursor)` | owner filter 有代码证据；cursor/goal 例外与重启边界需要 live HTTP 回归 |
| dev/proxy/session auth | `resolveOwner` 支持 session cookie、proxy `x-authenticated-user`、dev owner；生产 proxy 要 `PA_TRUST_PROXY_AUTH=true`，生产禁止 dev_owner | `server/src/http/auth.ts:88-155`；`server/tests/auth.test.ts`、`fleet-hardening.test.ts` |

## 3. 已知缺口

### G1 插件 lifecycle 持久化不是完整生命周期

**已实现的部分**：`assistant_plugins` 存储安装元数据、状态、digest、manifest 和 revision；`OfficePersistenceBridge.attach` hydrate；状态 mutation 通过 persist hook upsert。就代码看，重启后 enabled/disabled/killed 等状态应该能恢复。

**实际洞**：

- `hydrateFromStorage` 明确把 `content` 丢弃（`server/src/plugins/index.ts:164-168`），所以恢复的是元数据和 `ui_slots`，不是可再次验证/执行的原始插件内容。
- `persistHook` 的 `manifestJson` 写入没有 `content`、没有 `storage_json` 内容引用更新；`assistant_plugins.storage_json` 目前没有被 lifecycle bridge 使用（`server/src/office-persistence.ts:334-380`）。
- 没有在当前证据中看到“进程重启 → attach → `/v1/page-slots` 同一 owner 返回同一 enabled slot”的 integration test。
- 插件 install/transition 的 HTTP 路由调用 `persistence.settle()`，但 `attach` 与 server startup 的先后、写入失败后的可见状态没有端到端断言。

**判定**：元数据和状态持久化已实现；插件内容/可重验证材料及重启后 page-slots 续接是半成品，重启行为**需实测确认**。

### G1 验收建议

```text
同一 disposable PostgreSQL：install plugin(page slot) → enable → settle → 关闭 server → 新进程 attach → GET /v1/page-slots（同 owner）
断言：slot 存在、state=enabled、revision 单调、另一个 owner 返回 404/空 slots；写入失败不能返回假成功。
```

### G2 `parent_agent_ref` 覆盖率没有生产统计

**已实现的推导**：不是大部分无条件写入。`herdrParentProjection` 只有在 pane 的 terminal 关联 run、run 有 `parent_run_ref`、父 run 有 parent terminal、父 pane 在当前 owner 的 terminal map 中且 agent_ref 非空时才返回字符串；显式 top-level 才返回 null；缺可靠关系返回 undefined；循环返回 undefined + diagnostic。

**可见覆盖边界**：

- 代码直接证明三态和 cycle 规则，但没有 counter/metric 统计“所有 Herdr panes 中：string/null/undefined/cycle”的数量。
- 测试只覆盖四个合成场景：未接入、显式 top-level、可推导 child、cycle；`server/tests/herdr-hierarchy.test.ts:31-59` 没有真实 workspace snapshot 覆盖率。
- 因此不能回答生产覆盖率百分比。结论是：**推导覆盖率需实测确认**，当前只能说可靠关系存在时推导，其他情况保持未知，不伪造 parent。

### G2 验收建议

```text
对 disposable Herdr fixture / workspace snapshot 运行 projection：统计 parent_agent_ref 为 string/null/undefined、cycle diagnostic 的数量和分母；输出 JSON receipt。
断言：覆盖率 = string 数 / 可验证 parent 关系总数；undefined 不被转为顶层 null；cycle 不产生 parent edge。
```

### G3 队列、并发、预算是多点检查，缺少唯一强制边界

**当前多个点**：

- FairQueue admission：global/owner/team/runtime quota + active reservation；unknown 继续占 reservation。
- InteractionLane：每个 thread single-flight，unknown block/recover。
- Bot queue：`botMustWait`、`botCapacity`、owner global cap 和 queue limit。
- Team policy：max concurrency、max queued、budget units、approval ceiling。
- Durable RuntimeRepository：queue item claim/lease/fencing；canonical run kernel 另有 Run CAS。

这些点不是同一个数据结构或 transaction ledger。尤其 `TeamService.usage` 从 `store.runs` 计算，而 FairQueue 维护自身 items；代码没有证明两者对同一个 admission 在并发请求下永远一致。

**判定**：队列保护不是缺失，而是职责多层、强制点未统一；并发下是否出现“一个层已拒绝、另一层已受理”需实测确认。预算 reservation 也需核对是否与 gateway budget ledger 原子绑定。

### G3 验收建议

```text
同一 owner/team/bot/runtime 并发提交 N 个相同和不同 idempotency key 的 admission；同时读取 FairQueue、InteractionLane、queue lanes、Team usage、durable queue/run。
断言：只有一个 canonical admission/reservation；每一层 projection 对同一 receipt 给出一致 queue_state/active/queued；unknown 继续占 reservation；重复 key 只回放，不再占槽。
```

### G4 events_lost / reconcile 的 durable 依据不统一

**已实现的 durable 部分**：canonical kernel 的 Run status、reconcile_required、evidence、receipt、outbox 有明确 DB tables 与 transaction；重启 recovery 有 integration tests。

**半成品部分**：`RunEventSpine` 的 gap/events map 先写内存，再异步 enqueue DB upsert；pane `events_lost` 主要在 `ControlPlane`/Herdr pane projection 上，`assistant_plugins` 之外的普通 `store` 状态由 `core.ts` 维护。代码没有一条统一的 durable `events_lost`/gap aggregate 作为所有读路径真源。

**判定**：canonical Run reconcile 可续接；观测 gap、Herdr pane events_lost 和普通 projection 的重启续接**需实测确认**，不能把“有 attach”当作全部完成。

### G5 鉴权覆盖有 owner 入口，但缺少统一组合回归

**已实现的部分**：`resolveOwner` 统一处理 session/proxy/dev_owner；production proxy fail-closed；extensions/team routes 使用解析 owner；plugin data 另做 manifest permission filtering。

**缺口**：

- owner isolation 与 permissions 是两个不同层次：owner 决定谁能看到 plugin/team，manifest permission 决定 page payload 字段，不能相互替代。
- `/v1/page-slots` 有 projection unit test，但当前证据未显示同一 HTTP test 同时覆盖 owner A/B、plugin enabled/disabled、manifest permission filtering 和 404 不泄露。
- 新增或拆分 routes 若绕过 `http/server.ts` 统一入口，单独查 route 文件不能证明鉴权；需要 route matrix test。

**判定**：代码存在统一 owner gate，但“所有新路由覆盖”仍需矩阵实测确认。

## 4. 下一步排序

### A. 不做会出事

#### P0-1：冻结唯一 admission / reservation / lease 边界（S）

- **为什么现在做**：当前 FairQueue、InteractionLane、Bot queue、Team policy、durable queue 都能拒绝或占用资源；不先定义唯一裁决点，重试、unknown、预算和重启时会出现不同投影各说一套。
- **依赖**：`server/src/runtime/fair-queue.ts`、`server/src/runtime/interaction-lane.ts`、`server/src/queue/limits.ts`、`server/src/run-kernel/db-adapter.ts` 的现有 contracts；不需要新 provider。
- **验收断言**：建立 owner/team/bot/runtime 的并发提交矩阵；对每个 receipt 只允许一个 durable admission/reservation；重复 idempotency key 只回放；unknown 不释放 reservation；所有 queue/Team/Interaction projection 与 durable receipt 一致。
- **范围**：S（合同、矩阵测试和一个明确裁决入口；不重写所有队列实现）。

#### P0-2：把插件重启恢复做成可证明的 durable lifecycle（M）

- **为什么现在做**：当前 `assistant_plugins` 能保存状态/manifest 元数据，但 `content` 在 hydrate 时被丢弃，且没有重启后 page-slots 的真实证据；用户看到的 enabled page 可能和可执行/可验证材料脱节。
- **依赖**：`OfficePersistenceBridge.attach`、`PluginHost.hydrateFromStorage`、`assistant_plugins.storage_json`、`dispatchExtensionRoutes`。
- **验收断言**：disposable PostgreSQL 中 install→enable→settle→重启→GET `/v1/page-slots`；断言同 owner slot/state/revision/digest 恢复，另 owner 不可见；损坏或缺失内容不能假装 enabled；DB 写失败不返回成功。
- **范围**：M（内容引用/摘要恢复、启动顺序、integration evidence）。

#### P0-3：统一 events_lost/gap/reconcile 的 durable事实（M）

- **为什么现在做**：canonical Run kernel 有 durable reconcile，但 `RunEventSpine` 的 gap 是内存先行、异步写库，pane `events_lost` 又走另一套 projection。进程重启或 DB 写失败时可能出现“Run 可对账但观测缺口消失”的不一致。
- **依赖**：`RunEventSpine.attach/persist/settle`、`assistant_run_events`、Herdr pane projection、canonical `KernelEventRepository`。
- **验收断言**：在 gap open、events_lost、reconcile-required 三阶段分别重启；重启后 open gap、lost evidence、Run status、reconcile action 与重启前一致；模拟 persistence failure 时不能返回已持久化；同一 gap 不重复。
- **范围**：M（统一 durable read model + failure injection/integration tests）。

#### P0-4：补 owner/auth/permission 组合矩阵（S）

- **为什么现在做**：`resolveOwner`、owner filtering、page permission filtering 都有实现，但没有证明新路由的组合覆盖；错误 owner 若被投影为可见数据是直接数据泄露风险。
- **依赖**：`server/src/http/auth.ts`、`server/src/extensions/routes.ts`、`server/src/teams/routes.ts`、`server/src/http/server.ts`。
- **验收断言**：session/proxy/dev_owner 三种模式下，对 plugin/page-slot/team/SSE 做 owner A/B 请求；A 只见 A，B 返回 404 或空 projection；page manifest 未授权字段不出现；production dev_owner/proxy-untrusted fail closed；SSE replay 不跨 owner。
- **范围**：S（route matrix integration test + 失败语义固定）。

### B. 影响用户可见

#### P1-1：测量 parent hierarchy 覆盖率并完善缺口报告（S）

- **为什么现在做**：Workbench 已经消费 `parent_agent_ref`，但当前只有四个合成单测，没有真实 workspace 分母；UI 无法区分“顶层”与“尚未接入”。
- **依赖**：`herdrParentProjection`、Herdr workspace fixture、`server/tests/herdr-hierarchy.test.ts`。
- **验收断言**：一次 projection 输出 `{total, parent_string, explicit_top_level, unavailable, cycles, coverage}`；coverage 分母定义为“可验证 parent relation”；undefined 不归入 top-level；cycle 单独计数。
- **范围**：S（只做测量/证据和缺口分类）。

#### P1-2：为 page/plugin lifecycle 增加可读状态与失败原因投影（M）

- **为什么现在做**：`PluginState` 有 installed/enabled/disabled/killed/rolled_back/faulted，但 page slot 只返回 enabled slots；用户无法知道 disabled/faulted 页面为何没有出现，且卸载仍不存在。
- **依赖**：现有 `pluginView`、`listPageSlots`、`fault_detail`、`assistant_plugins`。
- **验收断言**：GET plugin/page diagnostics 能区分 disabled/faulted/invalid；错误原因不泄露 secrets/content；重启后状态与原因一致；page projection 继续只返回 enabled。
- **范围**：M（后端 projection/contract，不做 UI）。

#### P1-3：为 Team usage/queue/budget 提供同一 receipt 视角（M）

- **为什么现在做**：TeamService usage 从 `store.runs` 汇总，FairQueue 和 durable queue 各自维护状态；用户在 Team 面板看到的 active/queued/budget 可能无法和实际 admission 对账。
- **依赖**：`TeamService.project`、`queue/limits.ts`、FairQueue、RuntimeRepository、Gateway budget ledger。
- **验收断言**：同一 admission receipt 可查询 team/bot/lane/runtime reservation；active/queued/budget_reserved 在内存、durable queue、Team projection 中一致；settle/reconcile 后只释放一次。
- **范围**：M（只读统一 projection + contract tests）。

### C. 可延后

#### P2-1：插件 content/storage 完整恢复与版本化（L）

- **为什么可延后**：先完成 enabled page metadata/state 的重启证明，内容执行和真实 plugin artifact storage 需要独立不可变 artifact contract；现在直接扩展会把 page slot、plugin manifest、artifact storage 混在一起。
- **依赖**：P0-2 的 lifecycle evidence、artifact manifest/sha256 现有 runtime supply-chain contract。
- **验收断言**：同一 digest 的内容可恢复并重新验证；不同 digest 不覆盖；旧版本可读、当前版本单调；storage failure 状态可对账。
- **范围**：L。

#### P2-2：跨所有队列的公平性/压力观测（M）

- **为什么可延后**：先解决唯一强制点和一致性；在边界未冻结前做 p95/吞吐指标容易测出多个互相矛盾的队列。
- **依赖**：P0-1 的 canonical admission/reservation、可重放并发 fixture。
- **验收断言**：固定 N 个 owner/team/runtime 在并发压力下，记录拒绝原因、队列等待、reservation 泄漏、unknown 占用和 settle 延迟；重复运行结果不出现跨层计数漂移。
- **范围**：M。

## 5. 不该做的

1. **现在不新建第二套 queue/worker/orchestrator。** 已有 FairQueue、InteractionLane、Bot/Team queue 和 durable RuntimeRepository；缺口是裁决边界和一致性证据，不是再加一套实现。
2. **现在不把 `parent_agent_ref` 的 undefined 批量归零成 null。** 代码明确定义 undefined=hierarchy not integrated、null=explicit top-level；归零会伪造上游层级并破坏三态合同。
3. **现在不把 page slot 的 manifest permission 当作 owner authorization。** permission 只过滤字段，owner scope 仍由 auth + route/service 负责；合并两者会产生越权误判。
4. **现在不把内存 `RunEventSpine` 的 attach 叙述成全链路 durable。** attach/persist 有证据，但异步 pending、pane state 和启动顺序仍需重启/故障实测；不应先写“已解决”或直接做 UI cosmetic。
5. **现在不做真实 provider、付费模型、跨产品 chat SDK 或新的客户端。** 当前证据集中在本地 runtime、Herdr/ACP、owner-scoped contract；新外部 side effect 不属于这些已知缺口，也会绕过现有 application contract。
6. **现在不实现插件卸载、插件 artifact store 和 UI 大改作为同一任务。** 当前代码有状态 transition 与持久化，但卸载、内容恢复、诊断投影是不同生命周期问题，应先完成 P0-2 的重启证据，再单独冻结 artifact/deletion contract。
7. **现在不以 `events_lost=false` 或空数组作为未知数据的默认成功。** `events_lost`、gap、reconcile 必须保留 unknown/未接入/已关闭的区别；没有 durable 证据就显示需对账。

## 6. 计划出口与停止条件

- 任何 P0 任务都必须先产出可运行的 integration/contract assertion，再修改稳定合同；不能用截图或单元 mock 替代重启、跨 owner、并发或 persistence failure 证据。
- P0-1 完成前，不新增第二个 concurrency/budget enforcement point。
- P0-2 完成前，不宣称插件重启后 page-slots 已恢复；当前结论保持“元数据状态有持久化，完整 lifecycle 需实测”。
- P0-3 完成前，不把普通 event spine gap 与 canonical run reconcile 合并成一个已解决事实。
- 若实测显示同一 durable admission 在两个强制层重复扣 reservation，停止扩展功能，先回到 P0-1 修唯一裁决点。
