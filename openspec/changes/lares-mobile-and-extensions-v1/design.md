# Wave 18（P4）技术设计：移动端伴侣壳、扩展隔离与终态加固

## 1. 总体边界与架构拓扑

Wave 18 将 Lares 平台收敛为「通用核心底座 + 共享移动端内核 + 可选研发扩展（`dev-host`）+ 可选垂直行业/重视觉扩展」四象限正交结构。未显式开启可选扩展时，核心控制面与 Web/Mobile 客户端均保持零重型依赖、Fail-Closed 降级与完全可用的通用 Agent Team 工作流。

```mermaid
flowchart TB
    subgraph Core["Lares 通用核心底座（默认启用）"]
        CP["ControlPlane<br/>(goals/runs/subagents/approvals/triage/audit)"]
        CAP["GET /v1/capabilities<br/>(ExtensionCapabilityFlags)"]
        CC["@pa/client-core<br/>(mobile-outbox / mobile-companion [NEW])"]
        UK["@pa/ui-kit<br/>(mobile-companion [NEW] / BottomSheet)"]
        WEB["apps/web (5+1 IA)<br/>/inbox /bots /agents /connectors /assets /system + /fleet"]
    end

    subgraph Mobile["移动端伴侣壳（W18-1）"]
        PWA["apps/web PWA<br/>(manifest.webmanifest + sw.js + 4+1 tabs)"]
        CAPSHELL["apps/mobile-native<br/>(Capacitor webDir=../web/dist + native-bridge)"]
        PAMOB["@pa/mobile<br/>(MobileCompanionApp / FleetMobile 只读 / E2EE)"]
        PWA --> CC
        PWA --> UK
        CAPSHELL --> PWA
        PAMOB --> CC
        PAMOB --> UK
    end

    subgraph DevHost["可选扩展：dev-host（W18-2a / W18-2b）"]
        WT["server/src/runtime/worktree.ts + team-playbooks.ts"]
        GITX["node/internal/gitx/gitx.go (dev_host_git)"]
        MOCK["packages/api-mocks/src/acp-team-showcase-mock.ts"]
        DIFF["apps/web/src/pages/fleet/GitDiffPane.tsx"]
    end

    subgraph Vertical["可选扩展：垂直行业与重视觉（W18-3a / W18-3b）"]
        SRV_V["server/src/{commerce,media,scenarios}/"]
        THREE["Audit OfficeScene.tsx + lib/iso-scene.ts (three)"]
        GAL["library/photos/ + library/spatial/ (?lens=gallery)"]
        MKT["components/market/ + components/media/"]
    end

    CAP -->|capability gate| DevHost
    CAP -->|capability gate| Vertical
    Core -.->|disabled: 501 extension_disabled / 2D 降级| DevHost
    Core -.->|disabled: 501 extension_disabled / 注册表降级| Vertical
```

---

## 2. 移动端伴侣壳收敛状态机与交互时序（`W18-1`）

### 2.1 状态机设计

移动端伴侣在浏览器 PWA、`@pa/mobile` 与 Capacitor 原生壳（`apps/mobile-native`）之间共享单一状态机与离线指令发件箱，消除重复队列与双套配对逻辑。

```mermaid
stateDiagram-v2
    [*] --> Unpaired: 初次启动 / 无有效 PairedHostSession
    Unpaired --> PairingQR: 扫描桌面二维码 (scanPairingQrAndPair / 粘贴票据)
    PairingQR --> ConnectedLAN: SHA-256 指纹校验通过 + 局域网可达
    PairingQR --> ConnectedE2EERelay: SHA-256 指纹校验通过 + 仅中继可达
    PairingQR --> Unpaired: 指纹不匹配或票据过期 (Fail-Closed)

    ConnectedLAN --> Locked423: 服务端返回 HTTP 423 或 device_locked=true
    ConnectedE2EERelay --> Locked423: 服务端返回 HTTP 423 或 device_locked=true
    Locked423 --> ConnectedLAN: unlockWithBiometrics() + POST /v1/auth/unlock 成功
    Locked423 --> Locked423: 生物识别取消或失败 (保持脱敏只读锁屏态)

    ConnectedLAN --> OfflineOutbox: 网络断开 / navigator.onLine=false
    ConnectedE2EERelay --> OfflineOutbox: 网络断开 / 请求失败
    OfflineOutbox --> Resuming: networkStatusChange(connected=true) / appStateChange(isActive=true)
    Resuming --> ConnectedLAN: GET /v1/mobile/events/stream?since_seq=N + FIFO flush 全部成功
    Resuming --> OfflineOutbox: flush 遇错即停 (保留原 Idempotency-Key)
```

### 2.2 端到端唤醒、生物识别解锁与 `since_seq` 续传时序

```mermaid
sequenceDiagram
    participant Push as APNs / FCM / Web Push
    participant Native as apps/mobile-native (native-bridge)
    participant Core as @pa/client-core (OfflineOutbox & Cursor)
    participant UI as @pa/ui-kit (MobileApprovalSheet / FleetMobile)
    participant Server as ControlPlane (/v1/mobile/*)

    Push->>Native: pushNotificationActionPerformed / notificationclick
    Native->>Core: restoreSyncCursor() (since_seq)
    Core->>Server: GET /v1/mobile/events/stream?since_seq=<n>
    alt 设备处于锁屏保护态
        Server-->>Core: HTTP 423 device_locked
        Core->>UI: 渲染脱敏占位 (禁止操作敏感批准)
        UI->>Native: unlockWithBiometrics()
        Native->>Server: POST /v1/auth/unlock (Biometric assertion)
        Server-->>Native: 200 OK (unlocked)
        Core->>Server: GET /v1/mobile/events/stream?since_seq=<n>
    end
    Server-->>Core: 增量事件 (ActionIntent / Reconcile / FleetOverview)
    Core->>UI: 弹出 MobileApprovalSheet / ReconcileSheet / 只读 MobileFleetReadOnlyCard
    alt 用户在离线时提交审批或追问
        UI->>Core: outbox.enqueue(payload, fixed Idempotency-Key)
        Note over Core: 持久化至 OutboxStorage，遇错停止保障 FIFO 顺序
    end
    Native->>Core: appStateChange(isActive) / networkStatusChange(connected)
    Core->>Server: POST /v1/mobile/commands (Idempotency-Key)
    Server-->>Core: 200 OK -> outbox 移除队头并推进 seq
```

### 2.3 移动端收敛接口与数据边界

1. **`packages/client-core/src/mobile-outbox.ts [NEW]`**：承载无平台强依赖的 `OfflineOutbox`、`QueuedMobileCommand`、`MobileCommandPayload`、`OutboxStorage`、`createIdempotencyKey`、`FlushResult`（从 `apps/web/src/components/mobile/offline-outbox.ts` 抽离 React hook 外的纯逻辑并保持相同存储键 `lares.mobile.offline_outbox.v1`）。
2. **`packages/client-core/src/mobile-companion.ts [NEW]`**：承载 `MobileSyncCursor`（记录 `host_id`、`last_seq`、`transport_mode: 'lan' | 'e2ee_relay' | 'reconnecting' | 'offline'`）、`selectMobileTransport`（与 `apps/mobile/src/e2ee-pairing.ts` 整合）、`isBiometricLockedError(status)`（精准识别 HTTP `423`）以及 `applyMobileResumeEvents`（严格校验 `seq` 单调递增，遇到 `cursor_expired` 触发全量快照重拉而非重放陈旧队列）。
3. **`packages/ui-kit/src/mobile-companion.tsx [NEW]`**：导出纯令牌驱动的 `MobileApprovalSheet`、`MobileHostBanner`、`MobileFleetReadOnlyCard`（对应 `apps/mobile/src/FleetMobile.tsx` 逻辑收敛），所有触控热区满足 `>= 44px`（`min-h-11` / `h-12`），遵循 `scripts/check-ui-selectors.mjs`（零 hex、零裸 CSS）。
4. **兼容重导出**：
   - `apps/web/src/components/mobile/index.ts` 保留全部现有导出名（`OfflineOutbox`, `useOfflineOutbox`, `MobileHostBanner`, `MobileApprovalSheet`），其中 `useOfflineOutbox` 轻包装 `packages/client-core` 实例；`AppShell.tsx` 无需改动业务调用签名。
   - `apps/mobile/src/index.ts` 与 `apps/mobile/src/FleetMobile.tsx` 复用 `@pa/ui-kit` 的 `MobileFleetReadOnlyCard` 并保留原有导出。
5. **Capacitor 原生与 PWA 构建闭环**：
   - `apps/mobile-native/capacitor.config.ts` 固定 `webDir: '../web/dist'`、`androidScheme: 'https'`、`iosScheme: 'https'`、`cleartext: false`、`allowNavigation: ['localhost', '127.0.0.1', '*.local']`。
   - `apps/web/public/manifest.webmanifest` 与 `apps/web/public/sw.js` 严格指向 `#/inbox` 与现行 `5+1` 路径，Web Push 与 APNs/FCM 通知点击统一携带 `item_id` / `intent_id` 唤醒对应审批抽屉或只读机群摘要。
6. **只读硬不变量（`FleetMobile`）**：
   - `MobileFleetReadOnlyCard` / `FleetMobile` 仅渲染机群在线计数、配额警示、线程状态（`needs_you` 行转入只读回答/对账视图），**严禁出现**终端写入表单、任务派发按钮、线程迁移按钮或工作树操作入口；当 `locked === true` 时线程标题强制替换为 `'线程（锁屏已隐藏）'`。

---

## 3. 扩展能力门控与双域隔离设计（`W18-2a` / `W18-2b` / `W18-3a` / `W18-3b`）

### 3.1 能力开关与降级状态流

```mermaid
flowchart LR
    ENV["环境变量 / Server 运行时配置<br/>LARES_ENABLE_DEV_HOST / LARES_ENABLE_VERTICAL_EXTENSIONS"] --> REG["ExtensionCapabilityFlags<br/>(GET /v1/capabilities .features)"]
    REG -->|enabled = true| REAL["挂载真实路由 / CLI / MCP / Web Lazy Chunk"]
    REG -->|enabled = false (默认通用核心态)| GATE["server/src/extensions/capability-gate.ts [NEW]<br/>& apps/web/src/lib/extension-gate.ts [NEW]"]
    GATE -->|Server HTTP / CLI / MCP| ERR["Fail-Closed 501 / structured error<br/>code: extension_disabled"]
    GATE -->|Go node/internal/server| NODE_OFF["Hello.Capabilities 不通告 dev_host_git<br/>gitx RPC 返回 CodeUnsupported"]
    GATE -->|Web Pages| FALLBACK["2D / Registry / 核心表单降级<br/>(零 three chunk / 零裸 /v1/media/jobs)"]
```

### 3.2 统一契约与接口定义

#### A. `@pa/contracts` 与服务端能力门控接口

在 `packages/contracts/src/index.ts` 的 `CapabilitiesSummary.features` 增量扩展（并保持旧字段 `worktrees`、`commerce_entitlements_v1`、`multimodal_media_v1`、`scenario_crews_v1`、`spatial_canvas_v1` 向后兼容）：

```ts
export interface ExtensionCapabilityFlags {
  /** dev-host 研发工作树与本地 Git 差异/打包扩展 */
  dev_host_git: boolean
  dev_host_worktree: boolean
  /** 垂直行业扩展 */
  vertical_commerce: boolean
  vertical_media: boolean
  vertical_scenarios: boolean
  /** 前端重视觉扩展 */
  visual_office_3d: boolean
  visual_gallery_spatial: boolean
}

export type ExtensionKey = keyof ExtensionCapabilityFlags

export interface ExtensionDisabledErrorBody {
  error: 'extension_disabled'
  code: 'extension_disabled'
  extension: ExtensionKey
  message: string
  remediation: string
}
```

服务端新增 `server/src/extensions/capability-gate.ts [NEW]`：

```ts
export interface ExtensionRuntimeConfig {
  flags: ExtensionCapabilityFlags
  isEnabled(key: ExtensionKey): boolean
  assertEnabled(key: ExtensionKey): void // 未开启时抛出 ControlPlaneApiError(501, 'extension_disabled', ...)
}

export function resolveExtensionFlagsFromEnv(
  env: Record<string, string | undefined> = process.env,
): ExtensionCapabilityFlags
```

> **环境变量向后兼容演进（`yeisme-evolutionary-change-policy`）**：`resolveExtensionFlagsFromEnv()` 在 `server/src/extensions/capability-gate.ts` 解析垂直扩展开关时，以 `LARES_ENABLE_VERTICAL_EXTENSIONS` 为主变量，并接受 `W16-4b` 引入的 `LARES_ENABLE_VERTICAL_MODULES` 作为向后兼容回退别名（即当 `LARES_ENABLE_VERTICAL_EXTENSIONS` 未设置时按 `LARES_ENABLE_VERTICAL_MODULES` 判定 `vertical_commerce` / `vertical_media` / `vertical_scenarios`；细粒度 `LARES_ENABLE_COMMERCE` / `LARES_ENABLE_MEDIA` / `LARES_ENABLE_SCENARIOS` 优先级最高）。

#### B. `dev-host` 外置隔离（`W18-2a` & `W18-2b`）

1. **服务端 `worktree.ts` 与 `team-playbooks.ts`**：
   - `server/src/runtime/worktree.ts` 保留全部导出的 TypeScript 类型（`WorktreeMode` 等）与门控门面函数；当 `dev_host_worktree === false` 时，创建/合并 worktree 操作抛出结构化 `ControlPlaneApiError(501, 'extension_disabled', ...)`，而只读探测或清理路径按无工作树核心模式安全返回空结果，确保 `persistence.ts`、`cli.ts`、`mcp.ts`、`core.ts`、`brief/*`、`routines/orchestrator.ts`、`team-playbooks.ts` 等调用方在关闭 `dev-host` 下全部编译且核心测试通过。
   - `server/src/team-playbooks.ts` 将研发类剧本（强制 `herdr_template` / `worktree_mode`）隔离至 `DEV_HOST_PLAYBOOKS` 注册表，仅在 `dev_host_worktree === true` 时注入 `TEAM_PLAYBOOKS`；通用研究/运营/客服/审批剧本与 `ACTION_CATALOG` 在关闭 `dev-host` 时保持 100% 可用。
2. **Go 节点 `node/internal/gitx/gitx.go` 与 `node/internal/server/server.go`**：
   - `node/internal/server/server.go:101` 将 `"worktree"`, `"git.bundle"`, `"git.diff"` 绑定到 `Server.EnableDevHostGit bool`（CLI flag `--enable-dev-host-git` 或环境变量 `LARES_NODE_DEV_HOST_GIT=1`，默认 `false`）。
   - 未启用时，`Hello().Capabilities` 不包含上述 3 项且不宣布 `"dev_host_git"`；`server.go:522,534,549,562` 的 `gitx` 分支直接返回 `proto.Errf(proto.CodeUnsupported, "extension_disabled: dev_host_git is disabled")`，严禁开启任何监听端口。
3. **Mock 解耦 `packages/api-mocks/src/acp-team-showcase-mock.ts`**：
   - 将 `packages/api-mocks/src/index.ts:50,93` 的无条件导入替换为按需条件加载：仅当 `scenario === 'acp_team_showcase'` 或显式调用 `loadDevHostMocks()` 时动态导入 `./acp-team-showcase-mock`；默认 `'agent_team_ops'` 场景零依赖 `AcpTeamShowcaseMock`，并校验 `apps/web/vite.config.ts` 的 `verify-live-bundle` 插件在生产构建下零 `@pa/api-mocks` 泄露。
4. **Web `GitDiffPane.tsx` 宿主门控（`W18-2b`）**：
   - 新增 `apps/web/src/lib/extension-gate.ts [NEW]` 读取 `WorkbenchContext` `capabilities.features`（兼容 `worktrees` 与 `dev_host_git`）。
   - `WorkspaceDeck.tsx:154,183-196` 与 `FleetPaneWorkbench.tsx:13,189-195` 将 `GitDiffPane` 改为 `React.lazy(() => import('./GitDiffPane').then(m => ({ default: m.GitDiffPane })))`。
   - 当 `dev_host_git === false` 时，隐藏或禁用「改动（diff/changes）」入口并展示显式不可用降级卡片（引导改用只读文件浏览 `RemoteFilesPane` 或开启 `dev-host` 扩展），保证 `/fleet` 永不崩溃。

#### C. 垂直行业与重视觉扩展隔离（`W18-3a` & `W18-3b`）

1. **服务端垂直域（`W18-3a`）**：
   - `server/src/commerce/{index,service,store}.ts`、`server/src/media/index.ts`、`server/src/scenarios/index.ts` 通过 `ExtensionRuntimeConfig` 注册为可选垂直模块；`server/src/commerce/schema.ts` 保持原样并继续通过 `server/src/db/schema.ts:379` 重导出（不删除文件或删表，与 `tasks.md` 一致）。
   - **`http/server.ts:1485-1492`**：`dispatchCommerceRoutes`、`dispatchMediaRoutes`、`dispatchScenarioCrewRoutes` 先检查路径前缀（`/v1/commerce/*`、`/v1/media/*`、`/v1/scenarios/*`、`/v1/crew/*`）与能力位；若能力关闭则返回 `501` JSON `ExtensionDisabledErrorBody`。
   - **`cli.ts` & `mcp.ts`**：对 `commerce`、`media`、`scenarios` 子命令与 MCP 工具保留注册声明或门控检查，调用时返回结构化 `extension_disabled` 错误而非未捕获异常。
   - **7 个静态调用方精确门控清单**：
     1. `server/src/main.ts:22`：按能力位决定是否 `attachLaresV4Db` 与初始化 `commerceHub` 活跃调度器，关闭时跳过后台初始化。
     2. `server/src/db/schema.ts:379`：保留 Drizzle Schema 表导出以保证迁移快照与 `db:check` 向后兼容，避免破坏性删表。
     3. `server/src/office-bridge.ts:19`：`commerceHub` 查询按能力位返回空集合或 `extension_disabled`。
     4. `server/src/onboarding/routes.ts:4,825,968,1010`：`/v1/aigora/media/*` 检测 `vertical_media`，关闭时返回 `501 extension_disabled`。
     5. `server/src/runtime/native-tools.ts:9`：`mediaServiceFor` / `validateReferenceUris` 工具调用在 `vertical_media === false` 时返回结构化 `extension_disabled` 工具回执。
     6. `server/src/demo-live.ts:5`：`scenarioServiceFor` 仅在显式演示/扩展启用时执行。
     7. `server/src/panes/index.ts:5-8`：`commerceHub` / `scenarioServiceFor` 仅做只读类型与门控桥接，无扩展时退化为通用核心面板提示。
2. **前端重视觉与垂直插件隔离（`W18-3b`，显式前置依赖 `W18-2b` 创建 `apps/web/src/lib/extension-gate.ts [NEW]`）**：
   - **3D 办公室场景（`OfficeScene.tsx` + `apps/web/src/lib/iso-scene.ts`）**：
     - `AuditPage.tsx:19` 的 `OfficeTab` 与 `TeamInspector.tsx:8` 的 `OfficeGrid` 仅在 `visual_office_3d === true`（且 WebGL 可用、非 `prefers-reduced-motion`）时懒加载 `OfficeScene.tsx`；关闭时 `TeamInspector.tsx` 的 `'visual'` 页签与 `AuditPage.tsx` 渲染 2D 结构化状态摘要卡（零 `three` 导入），确保主入口 Chunk 零 `three` 字节（通过 `vite build` 产物检查断言）。
   - **相册与空间画布（`library/photos/` 5 文件 + `library/spatial/` 9 文件）**：
     - 保持 `LibraryPage` 默认渲染 `?lens=registry` 注册表；`AssetPreview.tsx:49`、`AssetsBrowser.tsx:73-109`、`AssetResults.tsx:43-49`、`AssetRows.tsx:6` 对 `photos/` 与 `spatial/` 采用能力位 + `React.lazy` 边界；当 `visual_gallery_spatial === false` 时，隐藏 `?lens=gallery` 空间画布入口并安全回退至 `RegistryList`。
   - **市场与媒体扩展及 3 处散落调用方（`components/market/` 6 文件 + `components/media/` 2 文件）**：
     - `BotsPage.tsx:76` 的 `MarketSummonDrawer` 与 `AssetsBrowser.tsx:91` 的 `AigoraMediaStudioDrawer`、`AigoraOAuthCallbackPage.tsx:6` 全部经 `isExtensionEnabled('vertical_commerce' | 'vertical_media')` 门控并懒加载。
     - **`ThreadComposer.tsx:51`**：将静态导入 `import { transcribeAigoraAudio } from './media/aigora-media-api'` 改为仅在 `vertical_media` 启用时动态 `import('./media/aigora-media-api')`；关闭态下语音输入优先走本地/浏览器兼容通道，或显示明确的扩展未启用提示。
     - **`InlineMediaCard.tsx:75` & `BotChat.tsx:572,602`**：严禁在 `vertical_media === false` 且非 `?mode=mock` 时裸调 `fetch('/v1/media/jobs...')`；封装至受能力位保护的 `@pa/api-client` / 扩展适配器方法，关闭时跳过后台轮询，卡片动作按钮提示「媒体扩展未启用」。

---

## 4. `App.tsx` 终态路由裁剪与全仓验证加固（`W18-4`）

### 4.1 `App.tsx` 重定向裁剪对照表（遵循 ADR 0009）

| 类别 | 路由 Path | 目标 Target | Wave 18 终态处理 |
|---|---|---|---|
| 默认与兜底 | `index`, `*` | `/inbox` | **保留**（主入口收口） |
| 保留书签（7 条） | `workbench`, `dispatch`, `today` | `/inbox` | **保留**（高频入口书签） |
| 保留书签 | `automation` | `/agents?view=automation`（或 `AutomationPage` 兼容挂载） | **保留**（对齐 `ADR 0009`） |
| 保留书签 | `runs/:ref` | `/agents?run=:ref`（透传 `:ref` 参数） | **保留**（深链溯源） |
| 保留书签 | `library` | `/assets` | **保留**（资产库旧书签） |
| 保留书签 | `settings` | `/system` | **保留**（系统设置旧书签） |
| 裁剪移除（20 条） | `base`, `work`, `quests`, `tasks`, `routines`, `approvals`, `goals`, `stage`, `market`, `apps`, `templates`, `cockpit`, `cockpit/:thread`, `runs`, `machines`, `media`, `archive`, `audit`, `commerce`, `safety` | 已在 Wave 15–17 完成内部引流 | **彻底移除**（不再存在于 `App.tsx`） |

### 4.2 E2E 路由与 `< 20ms` 性能基准重锚定

移除 `quests` 等 20 条旧重定向后，必须同步重锚定受影响的 Playwright 门禁测试，禁止放宽阈值：

1. **`contrast-axe.spec.ts:7,9` & `viewport-matrix.spec.ts:12,14`**：将 `#/dispatch` 改为 `#/inbox`，将 `#/quests?tab=decide` 改为 `#/system?section=stats`（覆盖审计/决策统计视角）。
2. **`four-state.spec.ts:8` & `reduced-motion.spec.ts:6`**：将 `#/dispatch` 改为 `#/inbox`。
3. **`lares-daily-v4.spec.ts:27,47,70,114,140-142` & `bots-v4-contract.spec.ts:70`**：将 `lares-daily-v4.spec.ts` 中 `#/dispatch`、`#/quests`、`#/tasks`、`#/media` 重锚定至 `#/inbox`、`#/agents`、`#/assets?lens=gallery`；将 `bots-v4-contract.spec.ts:70` 的 `/media` 重锚定至受 `vertical_media` 门控的 `/assets?lens=gallery`（`bots-persona-market.spec.ts` 则在 `W18-3b` 同步切至 `/bots` 招人抽屉 + `vertical_commerce` 门控）。
4. **`workbench-fixture.ts:36-37` & `workbench-perf.spec.ts`**：保持 `P95_BUDGET_MS = 20`（8 路 × 2000 事件，240 rAF 帧，≥ 50fps）不放松，将 `openWorkbench` 导航目标与舞台定位器从已退场的 `/#/workbench` + `[data-testid="workbench-shell"]` 重锚定至收敛后的 `/#/agents?mode=lanes`（`AgentsPage` 节拍/泳道舞台），验证事件洪峰 + 鼠标扫掠下 `p95Ms < 20`。

### 4.3 失败恢复、数据边界与 `AGENTS.md` 硬约束

- **未知状态不归零**：移动端 `since_seq` 跳号或 `cursor_expired` 时丢弃本地缓冲并全量重拉快照；`ReconcileSheet` 永不自动重试写请求。
- **敏感路径与 Preview Origin 隔离**：`GitDiffPane` 外置及移动端配对绝不放行 `.ssh/`、`.env*`、`*.pem`、`*.key`，`apps/mobile-native` 不向外部非受信任 Origin 注入 `pa_session`。
- **Go 静态构建与禁用 `-race`**：`node` 与 `desktop` 一律执行 `CGO_ENABLED=0 go test -count=1 ./...`、`go vet ./...`、`bun run build`、`bun run build:desktop`，并在 `bun run verify`（`node scripts/run-verification.mjs`）后校验 `temp/integration-test-runs/<run-id>/summary.json` 为 `"status": "passed"`。
