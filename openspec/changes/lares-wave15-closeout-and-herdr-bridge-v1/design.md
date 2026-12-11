# 设计：Lares Wave 15 Closeout and Herdr Bridge v1

> 本设计规范对应 `origin/develop@a2afc3a` 上 Wave 15A（`W15A-1..2`）与 Wave 15B（`W15B-1..4`, `W15B-5a`, `W15B-5b`, `W15B-6`）的架构实现边界，严格对齐 `docs/architecture/lares-wave15-plus-production-plan.md`、`docs/adr/0009-ia-5-plus-1-convergence.md`、`docs/design/lares-r2-core-modules-redesign.md` 与 `AGENTS.md`。

## Context

- `PR #77`（`connectors-v2.ts` 与 `ConnectorsPage` P0 止血）、`PR #78`（`PromptComposer` / `useComposerSession.ts` / `ThreadComposer` 去 `dense`）与 `PR #79`（`LibraryPage` 注册表主视图与 `ViewPopover`）已落地，但 Wave 14 遗留了多处耦合断点与过期引用：
  1. 内部路由与桌面/节点协议断点：`Hotbar.tsx:77`、`ShellSidebar.tsx:159,184`、`mobile-tabs.ts:4,20`、`GuidePage.tsx`、`desktop/capsule.go:107` 仍指向 `/workbench`、`/dispatch`、`/market`、`/media`、`/quests?tab=decide` 或 `/runs/:ref`；`node/internal/herdr/attach_unix.go:153` 仍调用不存在的 `herdr attach --pane` 且 `raw_stream_test.go:242` 用假 Python 脚本遮掩。
  2. Herdr 控制面与节点耦合：`server/src/main.ts:60,175-187` 与 `core.ts:79,2390` 仍绑定直连本地 `herdr.sock` 的 `SocketHerdrCoreClient` 与 `HerdrWorkspaceSync`，`FleetHerdrCoreClient` 尚把终态元数据存在易失内存 `Map`；`herdr.go:507-524` 仍向 `pane.resize` 发 `cols/rows`；`server.go:101` 无条件声明 git 能力。
  3. 契约、传输与 Mock 边界：`@pa/contracts` 缺少 `asset-registry.ts [NEW]` 与扩展后的 `asset-uri.ts:92`；`@pa/api-client` 缺少 `connectors-api.ts [NEW]`、`runtime-config-api.ts [NEW]` 与 `TransportResult<T>`；`@pa/api-mocks` 缺少 `runtime-config-mock.ts [NEW]` 且默认场景仍为 `'acp_team_showcase'`。
  4. 前端 IA 与组件收口：`scenes.ts:47-58` 仍为 6+1 栏；`CenteredAgentBar.tsx:1106` 仍为原生 `<textarea>` 且缺少 `<ConfirmDialog>`/`runReconcile`；`ThreadChatView.tsx:535` 仍挂载旧 `Composer`；`EngineModelConfigPopover` 与 `RuntimeModelPicker` 重叠；`LibraryPage` 仍留 `localFavorites`、重复 `assets-tag-input` 与 1000 条 `useAssetData`；`components/todo/` 与 `components/tasks/` 各 23 文件并存。

## Goals / Non-Goals

- **Goals**：
  1. 彻底清零 Wave 14 遗留 P0 死文件、失效内部路由及 Go 节点/桌面端协议失配；
  2. 完成 Herdr 控制面经 `FleetHub -> lares-node` 的单数据面收口与持久化绑定，保持 `herdr-workspace.ts` 诊断函数向后兼容；
  3. 补齐 `@pa/contracts`、`@pa/api-client`、`@pa/api-mocks` 跨包契约与 `TransportResult<T>` Fail-Closed 边界；
  4. 完成 `5+1` IA 收敛、三层输入器终态对齐、`LibraryPage` 遗留项清零及 `todo/` → `tasks/` 两阶段有界合并。
- **Non-Goals**：不拆分 `server/src/core.ts` 单体，不泛化非 Git `ExecutionLease` 或删除 `features/proactive/components/`（均归 Wave 16）；不引入禁限重型编辑器/状态库，不运行 `go test -race`。

---

## 决策 1：Wave 15A → 15B 依赖拓扑与写域有界执行流

```mermaid
flowchart TB
    subgraph W15A["Wave 15A：P0 收尾（零 DB 变更）"]
        W15A1["W15A-1 (~31 paths)<br/>清 bff-client(0 Git) & apparatus(5+1)<br/>修 mobile-tabs(4+1)/Hotbar/ShellSidebar/Guide/PWA/全站死链"]
        W15A2["W15A-2 (~6 paths)<br/>desktop/capsule.go:107 -> /inbox<br/>attach_unix.go:153 -> herdr agent attach<br/>raw_stream_test.go 真实参数契约测试"]
    end

    subgraph W15B["Wave 15B：P1 三泳道收敛（每 PR <= 50 暂存路径）"]
        L1["Lane 1 · W15B-1 (~18 paths)<br/>FleetHerdrCoreClient DB 持久化<br/>下线 SocketHerdrCoreClient & Sync<br/>herdr.go Resize vs pty_mode=raw<br/>server.go dev_host_git"]
        L2a["Lane 2a · W15B-2 (~20 paths)<br/>asset-registry.ts [NEW] & asset-uri.ts<br/>TransportResult<T> & connectors-api.ts [NEW]<br/>runtime-config-api.ts [NEW] & runtime-config-mock.ts [NEW]<br/>默认 'agent_team_ops' & dsh-plugin 回归"]
        L2b["Lane 2b · W15B-3 (~19 paths)<br/>ConnectorsPage 去 9 裸 fetch<br/>WorkbenchContext/plan-store/SystemPage/proactive 统一 isMockRequested<br/>EngineModelConfigPopover + RuntimeModelPicker 收敛"]
        L3a["Lane 3a · W15B-4 (~27 paths)<br/>scenes.ts 5+1 & App.tsx 默认 /inbox<br/>CenteredAgentBar -> PromptComposer(floating)+ConfirmDialog+reconcile<br/>ThreadChatView 脱离旧 Composer & LibraryPage 收尾"]
        L3b1["Lane 3b1 · W15B-5a (~41 paths)<br/>client-core/todo-*.ts + todo/ 23 模块迁入 tasks/<br/>重写 components/tasks/ 内 15 处 ../todo/ 导入"]
        L3b2["Lane 3b2 · W15B-5b (21 paths)<br/>11 外部源码 + 10 单测迁至 components/tasks/"]
        L3c["Lane 3c · W15B-6 (23 paths)<br/>物理删除 components/todo/ (23 文件)"]
    end

    W15A2 --> L1
    W15A1 --> L2a --> L2b --> L3a
    W15A1 --> L3b1 --> L3b2 --> L3c
```

- **数据边界与写域安全**：`packages/bff-client/` 为 0 Git 跟踪文件（仅磁盘未跟踪构建产物），清理不消耗暂存配额；`todo/`（23 文件）→ `tasks/`（23 文件，0 文件名重叠；`tasks/` 内含 15 个 `../todo/` 相对导入）拆分为三阶段：`W15B-5a`（`client-core` 3 文件 + 23 内部模块迁入 + 15 处 `../todo/` 更新，~41 路径）、`W15B-5b`（11 外部源码 + 10 单测，21 路径）与 `W15B-6`（23 删除，23 路径），确保每次暂存均处于 `scripts/check-staged.mjs` 50 路径红线以下。

---

## 决策 2：Lares × Herdr 显式桥接时序与降级状态机（`W15A-2` + `W15B-1`）

### 2.1 接口与数据边界

1. **`FleetHerdrCoreClient` 持久化绑定**：
   - 将 `server/src/runtime/fleet-herdr-client.ts:32-34` 原内存 `Map`（`labelsByTerminal`、`parentByTerminal`、`templateByTerminal`）持久化至控制面 DB（新增 `assistant_herdr_bindings` 表或 `FleetStore` `fleet_docs` `kind: 'herdr_binding'` 索引文档），键为 `(owner_ref, terminal_id)`，启动时水合至内存缓存，写入先落库再更新缓存。
   - `server/src/main.ts:60` 切换为 `new FleetHerdrCoreClient(() => control.fleetHub)`；移除 `main.ts:175-187` 的 `startHerdrWorkspaceSync` 轮询与 `herdr-core.ts:438,893` / `core.ts:79,2390` 对 `SocketHerdrCoreClient` 的类型/实例分支；`AcpHerdrMirror` 直接订阅 `FleetHub` 线程投影事件；`server/src/runtime/herdr-workspace.ts` 保留只读诊断函数（`diagnoseLocalHub`、`probeLocalHerdr`、`resolveHerdrWorkspaceSocket`、`HERDR_ALLOWED_KEYS`）供 `onboarding/routes.ts:6` 与 `office-bridge.ts:2` 消费。
2. **`lares-node` 协议修正（零监听端口）**：
   - `node/internal/herdr/attach_unix.go:153` 构造命令从 `exec.Command(resolvedBin, "attach", "--pane", paneID)` 修正为 `herdr agent attach <target>`（当接管标志为真时附加 `--takeover`），`<target>` 解析自 `AgentSessionProjection.herdr_agent_target`（或兼容经投影映射的 `pane_id`）。
   - `node/internal/server/raw_stream_test.go:242` 删除假 Python 脚本 `--pane` stub，替换为校验真实参数向量（`["agent", "attach", target]` 及 `--takeover`）与进程退出清理仅杀 attach 子进程、不终止底层会话的契约测试。
   - `node/internal/herdr/herdr.go:507-524` `Resize(ctx, terminalID, cols, rows)` 停止向 `herdr pane.resize` 发送 `cols`/`rows`，立即返回受控错误 `CodeUnsupported` 指示上层在精确尺寸同步场景调度 `pty_mode="raw"`（走 `executor.Native` `/dev/ptmx` `TIOCSWINSZ`）。
   - `node/internal/server/server.go:101` 将 `"worktree"`、`"git.bundle"`、`"git.diff"` 封装为按配置/策略开关声明的 `dev_host_git` 能力集，未启用宿主 Git 能力时节点仍可完整上报 `"telemetry"`, `"agents"`, `"terminal.mirror"`, `"terminal.raw"` 等核心能力。

### 2.2 桥接时序与故障恢复状态机

```mermaid
sequenceDiagram
    participant C as ControlPlane / AcpHerdrMirror
    participant F as FleetHerdrCoreClient (DB-backed)
    participant H as FleetHub
    participant N as lares-node (stdio NDJSON)
    participant P as herdr 0.9.5 / Native PTY

    C->>F: spawnTerminal(input + labels + parent + template)
    F->>H: dispatch(machine_ref, cwd, runtime, prompt)
    H->>N: terminal.start / pty_mode=raw|mirror
    N->>P: 创建会话并返回 thread_ref / terminal_id
    F->>F: 持久化 (terminal_id -> parent, template, labels)
    C->>N: 请求终端透传 (pty_mode="raw")
    N->>P: exec "herdr agent attach <target> [--takeover]"
    N-->>H: terminal.frame (seq 单调增量)
    Note over N,P: 若调用 Resize(cols, rows)：<br/>herdr.go 返回 CodeUnsupported；<br/>raw PTY 直接执行 ioctl TIOCSWINSZ
```

```mermaid
stateDiagram-v2
    [*] --> connected: FleetHub 节点在线
    connected --> live: dispatch 成功并落库绑定
    live --> finished: thread status = stopped | moved
    live --> observability_disconnected: 节点断连 / herdr.sock 失联
    observability_disconnected --> unknown: 拒绝盲目重跑，标记待对账
    unknown --> live: 节点重连后经 FleetHub 快照确认仍在运行
    unknown --> finished: 经对账确认会话已正常结束
    observability_disconnected --> native_fallback: pty_mode="raw" 回退 executor.Native
```

---

## 决策 3：规范连接器 10 态、`TransportResult<T>` 与 Runtime Config Fail-Closed 边界（`W15B-2` + `W15B-3`）

### 3.1 规范契约与传输接口

1. **`CONNECTOR_HEALTH_STATES` 单一真源**：
   - `packages/contracts/src/connectors-v2.ts:21-33` 规范 10 态字面量固定为：`ready`、`unconfigured`、`unauthorized`、`expired_token`、`rate_limited`、`degraded`、`unreachable`、`reconcile_required`、`disabled`、`unknown`。任何前端与传输层不得再使用未合入别名（如 `config_missing`/`auth_expired`）作为主状态枚举。
2. **`TransportResult<T>` 判别联合（`packages/api-client/src/`）**：
   ```typescript
   export type TransportResult<T> =
     | { ok: true; data: T }
     | {
         ok: false
         code: string
         message: string
         tone: 'error' | 'unknown'
         http_status?: number
         retry_after_ms?: number
       }
   ```
   - 新增 `packages/api-client/src/connectors-api.ts [NEW]`（`ConnectorsTransport`）承载 `listConnectors`、`createConnector`、`updateConnector`、`deleteConnector`、`probeConnector`、`syncConnector`、`listDeliveries`、`reconcileConnector`；将 `WorkbenchContext.tsx:1515-1536` 的 `listConnectors`/`probeConnector` 从静默 `return null` 改为返回 `TransportResult<T>`。
   - 新增 `packages/api-client/src/runtime-config-api.ts [NEW]`（`RuntimeConfigTransport`）严格镜像服务端端点：`GET/PUT /v1/runtimes/pi/config`、`GET /v1/runtimes/acp/auth-status`、`POST /v1/runtimes/acp/:runtime_ref/login`、`GET/PUT /v1/kernel/jev-policy`。
3. **Mock 隔离与默认场景收口（`packages/api-mocks/`）**：
   - 新增 `packages/api-mocks/src/runtime-config-mock.ts [NEW]`（`MockRuntimeConfigTransport`），承接原 `EngineModelConfigPopover.tsx:94-161` 的 `MOCK_PI_CONFIG`、`MOCK_ACP_ITEMS`、`MOCK_JEV_POLICY`，并经 `apps/web/src/lib/transport-mode.ts` 的 `select(...)` 按需懒加载。
   - `packages/api-mocks/src/index.ts:56` 默认场景从 `'acp_team_showcase'` 切换为 `'agent_team_ops'`；`WorkbenchContext.tsx:267-268`、`apps/web/src/components/plans/plan-store.ts:232`、`apps/web/src/pages/system/SystemPage.tsx:169` 与 `apps/web/src/features/proactive/store.ts:67` 统一调用 `isMockRequested()`（`@pa/api-client`），消灭分散 `?mode=mock` 正则判断。
   - 验证 `packages/dsh-plugin/`（`@yeisme/dsh-personal-assistant`）在 `@pa/contracts` 扩展后只读与 RPC 桥接零回归。

### 3.2 Fail-Closed 传输与健康流转图

```mermaid
flowchart LR
    REQ["UI 调用 (ConnectorsPage / ComposerEngineCapsule)"] --> GATE{"isMockRequested()?"}
    GATE -- "true (且非生产禁止态)" --> MOCK["懒加载 @pa/api-mocks<br/>MockConnectorsTransport / MockRuntimeConfigTransport<br/>默认 scenario='agent_team_ops'"]
    GATE -- "false (默认生产路径)" --> LIVE["@pa/api-client<br/>ConnectorsTransport / RuntimeConfigTransport"]
    LIVE --> RES{"HTTP 响应与 Schema 校验"}
    RES -- "2xx 且 zod 校验通过" --> OK["TransportResult: { ok: true, data }"]
    RES -- "401/403/400/5xx/Schema 错误" --> ERR["TransportResult: { ok: false, tone: 'error', code }<br/>渲染 Fail-Closed ErrorState / 横幅"]
    RES -- "网络超时 / 未知回执" --> UNK["TransportResult: { ok: false, tone: 'unknown' }<br/>锁定重发，仅允许 reconcile"]

    OK --> HEALTH{"health_state (10 态)"}
    HEALTH -- "ready" --> ACT1["允许测试/同步/编辑路由"]
    HEALTH -- "unconfigured / disabled" --> ACT2["配置引导 / Kill-Switch 提示"]
    HEALTH -- "unauthorized / expired_token" --> ACT3["禁用自动轮询，引导 reauth / refresh_token"]
    HEALTH -- "rate_limited" --> ACT4["启用 retry_after_ms 冷却锁"]
    HEALTH -- "degraded / unreachable" --> ACT5["按 capability_scopes 局部降级 / 手动探活"]
    HEALTH -- "reconcile_required / unknown" --> ACT6["禁止盲重试，唯一允许 reconcile 对账"]
```

---

## 决策 4：`5+1` 信息架构、三层输入器、Asset Registry 与 `todo/` → `tasks/` 收敛（`W15B-4`..`W15B-6`）

### 4.1 资产契约与 URI 扩展

- 新增 `packages/contracts/src/asset-registry.ts [NEW]`：定义 `ASSET_REGISTRY_SCHEMA = 'lares.asset_registry.v1'`、`UNIFIED_ASSET_KINDS`（`artifact`、`workspace_file`、`skill`、`memory`、`prompt_app`、`blueprint`、`bot_preset`、`context_pack`）、`ASSET_LIFECYCLE_STATES`（`draft`、`active`、`deprecated`、`archived`）、`ASSET_VISIBILITY_SCOPES`（`private`、`team`、`workspace`、`public`）、`AssetAclGrant`、`AssetVersionSnapshot` 与 `AssetRegistryEntry`（含 `starred: boolean`、`rating?: 1|2|3|4|5`、`write_gate_required: boolean`），并在 `packages/contracts/src/index.ts` 导出。
- 扩展 `packages/contracts/src/asset-uri.ts:92`：`ASSET_REF_RE` 支持前缀 `(?:art|ast|skl|mem|app|tpl|preset|cpk)_[A-Za-z0-9_-]{3,80}`，`LARES_ASSET_URI_RE` 兼容可选版本锚点 `(?:@([A-Za-z0-9_-]{3,80}))?`，严守零宿主机路径与敏感路径黑名单阻断。

### 4.2 三层输入器收敛与双模型选择器分层

- **L1 (`packages/ui-kit/src/composer/PromptComposer.tsx`)**：保留 `layoutVariant="floating" | "compact" | "full"`、受控 `value`/`onValueChange`、`PromptComposerHandle` 与 `elicitationSlot`。
- **L2 (`apps/web/src/components/composer/useComposerSession.ts`)**：作为 `ThreadComposer` 与 `CenteredAgentBar` 的唯一共享会话引擎（包含 Fail-Closed `resolveSlashInput`、`suggestCommands`、`detectLaresAssetUris`、`buildPageContextChip`）。
- **L3 轻薄外壳迁移**：
  - `CenteredAgentBar.tsx:1106` 移除原生 `<textarea>` 与非 Portal 弹层，改渲染 `<PromptComposer layoutVariant="floating" />`；`:514-521` 的 `needs_confirmation` 接入 `@pa/ui-kit` `<ConfirmDialog>`，`unknown` 接入 `runReconcile` 对账恢复条，不再拒绝或静默吞掉操作。
  - `ThreadChatView.tsx:535` 脱离 `packages/ui-kit/src/bots.tsx:431` 旧 `Composer`，迁移至 `ThreadComposer`（`compact`）或 `PromptComposer` + `useComposerSession`，旧 `Composer` 保留 `@deprecated` 兼容导出或同步清理测试引用。
  - `EngineModelConfigPopover` 与 `RuntimeModelPicker`（`apps/web/src/components/composer-toolbar/pickers.tsx:30-82`）合并为一级胶囊 **`ComposerEngineCapsule`**（切换引擎、发送模式与自主护栏档位）+ 二级弹窗 **`EngineAdvancedSettingsDialog`**（Pi 模型参数、ACP CLI 登录与 JEV 判定策略，经 `RuntimeConfigTransport` 持久化）。

### 4.3 三层输入器与 `todo/` → `tasks/` 三阶段收敛图

```mermaid
flowchart TB
    subgraph Composer["三层输入器终态 (W15B-4)"]
        L3A["CenteredAgentBar<br/>PromptComposer(floating) + ConfirmDialog + runReconcile"]
        L3B["ThreadComposer / ThreadChatView<br/>PromptComposer(full/compact)"]
        L2["L2: apps/web/src/components/composer/useComposerSession.ts<br/>Fail-Closed Slash / PageContextChip / Asset URI"]
        L1["L1: packages/ui-kit/src/composer/PromptComposer.tsx"]
        ENG["ComposerEngineCapsule + EngineAdvancedSettingsDialog<br/>(替代 EngineModelConfigPopover + RuntimeModelPicker)"]
        L3A --> L2
        L3B --> L2
        L2 --> L1
        L3B --> ENG
    end

    subgraph Tasks["todo/ -> tasks/ 三阶段收敛 (W15B-5a -> W15B-5b -> W15B-6)"]
        CC["packages/client-core/src/todo-*.ts<br/>共享任务视图模型"]
        S1A["Stage 1a (W15B-5a, ~41 paths)<br/>23 内部模块并入 tasks/ + 15 处 ../todo/ 更新"]
        S1B["Stage 1b (W15B-5b, 21 paths)<br/>11 外部源码 + 10 单测切换至 components/tasks/"]
        S2["Stage 2 (W15B-6, 23 paths)<br/>物理删除 components/todo/ (23 文件)"]
        CC --> S1A --> S1B --> S2
    end
```

### 4.4 `5+1` IA 与 `LibraryPage` 收尾规则

- `apps/web/src/app-shell/scenes.ts:47-58` 锁定 5 个 `'main'` 槽位（`inbox`、 `bots`、`agents`、`connectors`、`assets`）+ 1 个 `'foot'` 槽位（`system`）；`automation` 并入 `agents`（`also: ['/automation']`）；`bots.also` 仅保留 `['/teams']`（移除 `/fleet`、`/machines`）。
- `apps/web/src/App.tsx:89,137` 默认落点切至 `/inbox`，历史重定向别名（`workbench`、`dispatch`、`today`、`approvals` → `/inbox`，`runs/:ref` → `/agents?run=:ref`，`automation` → `/agents?view=automation`）在 Wave 15B 保持兼容。
- `LibraryPage`：`AssetsBrowser.tsx:204` 用持久化 `starred` 替代内存 `localFavorites`；删除 `:1279` 重复 `assets-tag-input`（统一保留 `AssetInspector`）；`AssetSideView.tsx:7` 与 `GenomeWorkshop` 退役 1000 条全量 `useAssetData`；`useSpatialAssets.ts:84` 修复 `content_path: ''` 伪装产物注入；`assets*.spec.ts` / `media.spec.ts` 携带 `?lens=gallery`，并修复 `bots-teams-group.test.tsx`（`#/teams`）基线回归。

---

## Risks / Trade-offs

1. **`herdr-workspace.ts` 局部保留带来的短期并存**：`onboarding/routes.ts:6` 与 `office-bridge.ts:2` 依赖 `diagnoseLocalHub`/`probeLocalHerdr`；因此 `W15B-1` 仅移除 `startHerdrWorkspaceSync` 后台同步，避免跨模块大改扩大写域，待 Wave 18 `dev-host` 外置时统一收口。
2. **`SocketHerdrCoreClient` 切换导致无在线节点时的行为差异**：切换至 `FleetHerdrCoreClient` 后，若本地 `lares-node` 未连接 `FleetHub`，`isConnected()` 返回 `false` 并报 `observability_disconnected`（Fail-Closed），不会再绕过控制面偷偷读本地 `herdr.sock`。测试套件需通过 `FleetHub` 注入连接态夹具。
3. **`todo/` 三阶段合并的中间态成本**：`W15B-5a` 与 `W15B-5b` 合入后 `components/todo/` 会在仓库短暂留存一个 PR 窗口直至 `W15B-6` 删除，但换取每次提交均 `<= 41` 路径、严格满足 `check-staged.mjs` `<= 50` 门禁且零相对 `../todo/` 断层。
4. **UI 样式与禁限库红线**：`ComposerEngineCapsule`、`EngineAdvancedSettingsDialog`、`ConfirmDialog` 均复用 `@pa/ui-kit` 与 `@pa/tokens`，严禁新增 `.css` 文件、硬编码 hex 颜色或原生 `<select>`。

## Migration Plan

1. **Wave 15A（先行止血）**：先合并 `W15A-2`（Go 节点/桌面胶囊修复，无前端依赖）与 `W15A-1`（Web 死残留与过期路由清零，依赖 `ADR 0009`）。
2. **Wave 15B 并行/串行三泳道**：
   - **Lane 1 (`W15B-1`)** 在 `W15A-2` 后执行服务端 `FleetHerdrCoreClient` DB 持久化与 `herdr.go`/`server.go` 对齐；
   - **Lane 2 (`W15B-2` → `W15B-3`)** 在 `W15A-1` 后落地跨包契约/Client/Mock 与前端 `ConnectorsPage`/`EngineModelConfigPopover` 迁移；
   - **Lane 3 (`W15B-4`；以及独立链 `W15B-5a` → `W15B-5b` → `W15B-6`)** 完成 `5+1` IA、三层输入器、`LibraryPage` 收尾与 `todo/` → `tasks/` 三阶段合并。
3. **验证与放行**：每个子 PR 提交前均须设置 `LARES_WRITE_SCOPE` 并通过 `node scripts/check-ui-selectors.mjs`、`node desktop/build.mjs --prepare` + `CGO_ENABLED=0 go test -count=1 ./...`（严禁 `-race`）与 `bun run verify`（产出具脱敏 `"status": "passed"` 的 `temp/integration-test-runs/<run-id>/summary.json`）。
