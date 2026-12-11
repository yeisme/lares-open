# 设计：Personal Assistant 共享客户端核心与冷静个人助理工作台

## 1. 架构与数据流

客户端严格定位为 `PHASE: FRONTEND` 的薄投影与意图提交层，所有业务真源保留在控制面与对应领域 owner。

```mermaid
flowchart LR
    subgraph WebApp [apps/web · Calm Workbench]
      Shell[AppShell + CmdK + SafetyBanner]
      Pages[Today / Goals / Approvals / Runs / Archive / Safety]
      Inspector[Right Inspector / Mobile Sheet]
    end

    subgraph SharedCore [packages/*]
      UIKit[packages/ui-kit<br/>Tailwind v4 @theme + Radix]
      Core[packages/client-core<br/>Snapshot/Event Store + Guards]
      Contracts[packages/contracts<br/>v0.1 & assistant.*.v1 + Fail-Closed]
      BFF[original BFF client<br/>fetch + SSE + Idempotency/If-Match]
    end

    subgraph Upstream [Control Plane / Mock Boundary]
      Live[BFF /v1 & /api/v1<br/>Default Live Fail-Closed]
      Mock[Contract-Derived Mock Engine<br/>Explicit ?mode=mock Only]
    end

    Pages --> UIKit
    Shell --> Core
    Pages --> Core
    Inspector --> Core
    Core --> Contracts
    Core --> BFF
    BFF -->|default| Live
    BFF -->|?mode=mock or MSW| Mock
```

## 2. Snapshot + SSE Cursor 同步与错误恢复状态机

```mermaid
stateDiagram-v2
    [*] --> probing
    probing --> unavailable: BFF unreachable / capability missing
    probing --> loading_snapshot: capabilities verified
    loading_snapshot --> synchronized: ui_snapshot + cursor stored
    loading_snapshot --> unavailable: 401/503/network error
    synchronized --> synchronized: SSE event (new event_id & monotonic revision)
    synchronized --> recovering: 410 cursor_expired / Herdr events_lost
    recovering --> synchronized: discard event buffer + fresh ui_snapshot
    recovering --> unavailable: snapshot fetch failed
```

### 关键不变量

1. **事件幂等与单调性**：客户端按 `event_id` 去重；同一 `aggregate_ref` 若收到 `aggregate_revision <= current.revision` 的乱序/重复事件直接忽略；若 `aggregate_revision > current.revision + 1`，标记该资源需重拉或触发有界刷新，不猜测中间状态。
2. **游标失效与 `events_lost`**：收到 `410 cursor_expired` 或 Herdr `events_lost` 时，立即进入 `recovering` 横幅提示，清空事件缓冲并重新拉取 `ui_snapshot` 原子替换，绝不把旧事件重放到新快照上。
3. **会话权威不混淆**：`Bot queued`、`Herdr working`、`Hermes API Session` 与 `ProductRun completed` 各自渲染独立来源与生命周期徽章，任何单项终态都不会在前端把 `Goal` 自动标为 `completed`。
4. **Tier 2 审批绑定与 Tier 3 禁用**：Tier 2 `ActionIntent` 预览弹窗锁定打开时的 `(revision, payload_digest)`；若后台推送新版本导致任一值变化，确认按钮立即失效并提示重新核对最新预览。Tier 3 动作始终只读置灰并给出安全替代提示。
5. **Unknown 零盲目重试**：状态为 `unknown` 或 `reconcile_required` 的 `ActionIntent` / `ProductRun` / `CommitmentLoop` 隐藏普通重试按钮，仅提供「发起对账（Reconcile）」；仅当对账结果为 `confirmed_not_applied` 时才解锁携带原业务幂等身份的受控重提。
6. **隐私与存储边界**：`localStorage` 只允许持久化 `theme`、`density`、`sidebarCollapsed`、`inspectorOpen` 四个 UI 布局键；严禁存储草稿正文、会话内容、通知摘要或任何 Token。设备处于 `locked` 状态时，非 `public` 级内容只渲染 `redacted_preview` 并仅保留 `lockScreenSafe` 动作。

## 3. 测试与证据分层

- **Unit (`packages/contracts`, `packages/client-core`)**：Vitest 验证未知枚举 fail-closed、SSE 乱序/重复/跳号/`events_lost`/`cursor_expired` 同步机、审批 digest 失效守卫、Goal 状态不越权推导与存储白名单。
- **Component Integration (`apps/web`)**：Vitest + Testing Library + MSW 验证无 `?mode=mock` 默认 fail-closed 阻断页、Tier 2 审批请求头（`Idempotency-Key` + `revision` + `payload_digest`）、`unknown` 对账流转、锁屏脱敏遮罩与命令面板交互。
- **Browser E2E & Accessibility (`apps/web`)**：Playwright + `@axe-core/playwright` 在 `1440×900`、`1280×800`、`1024×768`、`390×844` 四个视口及 `prefers-reduced-motion: reduce` 下验证布局、焦点回收、无障碍规则与零控制台报错，并由 `scripts/run-verification.mjs` 产出脱敏六件套证据包。
