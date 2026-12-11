status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Lares 系统架构总览

> 本文件证据等级：E2（按当前仓内目录、导出和调用路径核对）。
> 采集时间：2026-11-20。本文只描述已存在的结构；无法由代码确认的边界标为「待确认」，并给出核对位置。

Lares 的控制面由 Web 消费端、桌面宿主、服务端、共享包、执行节点组成。服务端持有业务状态与写入边界，Web 负责呈现和用户交互，桌面负责本机宿主能力，node 负责零监听端口的本机执行，packages 负责跨层契约、适配和 UI 组件。

## 一张图看懂分层

```mermaid
flowchart TB
    User[用户 / 浏览器 / WebView]
    Web[apps/web
React 路由、AppShell、页面、状态消费]
    Desktop[desktop
MyGo 宿主、renderer、loopback daemon、local bridge]
    Server[server
HTTP 控制面、应用 dispatcher、run-kernel、fleet、runtime、plugins]
    Contracts[packages/contracts
共享类型、schema、错误码、稳定契约]
    SDK[packages/api-client
REST、SSE、WebSocket]
    Core[packages/client-core
纯 UI/domain selectors、命令与状态推导]
    UiKit[packages/ui-kit
React primitives、HUD、i18n、可访问交互]
    Node[node
lares.node.v1 stdio、执行器、PTY、git/fs/ports/tunnel]
    Storage[(PGlite / PostgreSQL / 文件与 worktree)]
    Herdr[Herdr / native runtime / TUI]

    User --> Web
    User --> Desktop
    Desktop --> Web
    Web --> SDK
    Web --> Core
    Web --> UiKit
    Web --> Contracts
    SDK --> Contracts
    Server --> Contracts
    Server --> Storage
    Server --> Node
    Server --> Herdr
    Node --> Herdr
    Desktop --> Server
    Core --> Contracts
    UiKit --> Contracts
```

### 各层职责边界

| 层 | 真实目录 | 职责边界 | 允许依赖 | 不许跨层 |
| --- | --- | --- | --- | --- |
| 客户端 | `apps/web/` | React 路由、AppShell、页面、交互状态、投影消费、声明式/沙箱页面宿主 | `@pa/contracts`、`@pa/api-client`、`@pa/client-core`、`@pa/ui-kit` | 不直接读数据库、文件系统或 server 内部模块；不把 UI 状态当成控制面事实；不能绕过 SDK 写控制面 |
| 桌面宿主 | `desktop/` | MyGo/WebView、renderer 资产、受信页面检查、本机 daemon、loopback proxy、opaque local asset bridge | renderer 构建产物、本机进程与 loopback HTTP | 不把主机文件路径暴露给 WebView；不把桌面锁屏绕过成前端开关；不把 node 协议逻辑复制进 UI |

> 桌面宿主的技术栈、安全边界、服务器选择与「是否还是 Tauri」的判定，见 [桌面宿主（Go + MyGo）](./desktop-host.md)。仓内没有 `src-tauri/`、`tauri.conf.json` 或 `Cargo.toml`。
| 服务端控制面 | `server/src/` | HTTP 路由、鉴权、应用命令 dispatcher、持久化、Run/审批/Fleet/插件生命周期、SSE/WS 边界 | contracts、数据库、node stdio、Herdr socket、runtime adapters | kernel 不认识比分或 HUD 文案；领域服务不让 Web 直写存储；路由不得绕过 owner、权限、revision、idempotency、receipt gate |
| 共享契约 | `packages/contracts/` | schema、类型、错误码、状态枚举、跨端稳定字段 | 仅契约级依赖 | 不持有 DOM、React context、网络 transport、数据库连接或运行时副作用 |
| SDK 客户端 | `packages/api-client/` | REST、SSE、WebSocket 请求和响应适配 | contracts | 不创建业务真相、不伪造 live 成功、不在 mock 分支静默替代 live；未知、超时和 5xx 保留 reconcile/unknown 语义 |
| 客户端核心 | `packages/client-core/` | 纯函数 selectors、排序、命令构造、显示状态推导和可测试 domain helpers | contracts | state/domain 逻辑不碰 DOM、`window`、`document`、存储或 `Date.now()`；时间必须由参数注入；不 import server 或 ui-kit |
| UI 组件 | `packages/ui-kit/` | 可复用 React primitives、HUD、表单、i18n、ARIA、动效与布局组件 | contracts、tokens、React | 不 import server、SDK transport 或页面业务 store；不把页面数据访问藏进通用组件；动效必须遵守 reduced motion |
| 执行节点 | `node/` | `lares.node.v1` NDJSON stdio、PTY/执行器、git/fs/端口发现、quota、tunnel、遥测 | Go 标准库、本机进程与文件系统 | 零监听端口；不拥有 Web session、业务审批或 UI 状态；敏感路径在 node 侧阻断；不自行重跑未知操作 |

「kernel 不认识比分」是领域边界规则：`server/src/run-kernel/` 只处理 Run 生命周期、receipt、reconcile 和 worktree port，不知道 UI 的 HUD/比分/颜色。`apps/web` 的 HUD 组件不得 import kernel 或直接读取 kernel 存储。`packages/client-core` 与 `packages/contracts` 的 state/selector 代码不得碰 DOM、`Date.now()` 或网络副作用。lint、typecheck、UI selector 守卫和测试共同维护这些边界。

硬规则按层执行：

- kernel 不认识比分、HUD 文案、颜色或页面布局。
- HUD 不 import kernel/data 私有模块，也不把控制面存储当作组件状态源。
- state/selector 不碰 DOM、`window`、`document`、`Date.now()` 或网络副作用；时间和外部快照由调用方显式传入。
- contracts 不 import UI、transport、数据库或宿主 API。
- node 不监听端口，Web 不直连 node；所有 node 操作走 server 的 owner-scoped 边界。


## 数据流一：一次 Run 的生命周期

真实 Run 状态转换位于 `server/src/run-kernel/lifecycle.ts`，receipt gate 位于 `server/src/run-kernel/receipt-gate.ts`。应用 dispatcher 负责 owner、权限、审批、revision 和幂等入口；执行效果通过 outbox/worker 路径推进，验收通过后才形成 receipt。

```mermaid
sequenceDiagram
    participant UI as apps/web
    participant SDK as api-client
    participant Dispatch as server application dispatcher
    participant Kernel as server run-kernel
    participant Queue as queue / runtime
    participant Worker as node 或 runtime adapter
    participant Gate as ReceiptGate
    participant Repo as RunRepository / DB
    participant Merge as brief merge / worktree

    UI->>SDK: 提交命令（owner、idempotency、payload digest）
    SDK->>Dispatch: dispatch(request)
    Dispatch->>Dispatch: identity、permission、approval、revision 校验
    Dispatch->>Repo: admission + canonical accepted result
    Repo-->>Dispatch: accepted / queued ref
    Dispatch-->>SDK: canonical result（poll 或 stream）
    Queue->>Kernel: accepted → queued → running
    Kernel->>Worker: 取 outbox effect，带 fencing token
    Worker-->>Kernel: executor claim / effect outcome
    Kernel->>Gate: command_ref + payload_digest + acceptance command
    Gate->>Repo: 校验 active worktree lease
    Gate->>Gate: 执行 acceptance，生成 execution receipt
    Gate-->>Kernel: passed / failed / reconcile_required
    alt acceptance 通过
        Kernel->>Repo: running → succeeded，保存 receipt
        Repo-->>UI: receipt-backed completion
        UI->>Merge: 展示合并/审批入口
        Merge->>Repo: 审批通过后 merge --no-ff，再清理 lease
    else 超时、租约缺失或未知
        Gate->>Repo: running → unknown
        Repo-->>UI: reconcile required，不自动重跑
    end
```

`unknown` 只能进入 `reconciling`，不能直接当失败或成功。终态合并不是 `RunLifecycle` 的 UI 操作，而是 brief merge/worktree 领域在 receipt、approval digest、branch/base 仍匹配时执行。当前代码能证明 receipt gate、reconcile 和 merge gate，无法证明所有 ProductRun 都统一经过同一条 `RunKernel` 入口，具体聚合映射待确认，核对 `server/src/application/dispatcher.ts`、`server/src/run-kernel/` 和 `server/src/brief/merge.ts`。

## 数据流二：一次 herdr 会话的接入

Fleet thread 投影、短期 terminal ticket、WebSocket stream 和 Web 端 native session/terminal view 是四个边界。`server/src/fleet/threads.ts` 将 node agent 映射为 FleetThread，`ticket.ts` 保护 WebSocket upgrade，`terminal-ws.ts` 发送 frame/history/state，Web 端 `HerdrNativeSession` 负责状态和回合摘要，`TerminalView` 是轻量 TUI 逃生口。

```mermaid
sequenceDiagram
    participant Node as node / Herdr
    participant Fleet as server fleet hub
    participant Threads as FleetThread projection
    participant Ticket as terminal ticket
    participant Web as apps/web Fleet / cockpit
    participant WS as terminal WebSocket
    participant Native as HerdrNativeSession
    participant TUI as TerminalView 逃生口

    Node->>Fleet: agents / workspace snapshot 或事件
    Fleet->>Threads: projectAgent(machine_ref, agent, prev)
    Threads-->>Web: fleet threads / herdr panes 投影
    Web->>Fleet: 选择 thread，申请短期 terminal ticket
    Fleet->>Ticket: issueTerminalTicket(owner, thread_ref)
    Ticket-->>Web: 一次性 ticket + expires_at
    Web->>WS: upgrade /v1/fleet/terminals/:ref/stream?ticket=…
    WS->>Fleet: redeem ticket，按 owner/thread attachTerminal
    Fleet-->>WS: state、history、frame
    WS-->>Web: 观测事件与终端帧
    Web->>Native: 先显示状态、workspace、turn、observability
    alt 原生投影视图可用
        Native-->>Web: idle / working / blocked / unknown / disconnected / events_lost
    else 需要直接接管终端
        Web->>TUI: 打开 TerminalView
        TUI->>WS: input / keys / resize
        WS->>Fleet: 校验消息大小、键集合和尺寸
    end
    alt socket/事件断开
        Fleet-->>Web: observability_disconnected 或 events_lost
        Web->>Fleet: reconnect / refresh projection
    end
```

原生视图的状态不明只提供重新连接观测，TerminalView 才提供直接输入、ANSI 屏幕、历史、搜索和 resize。WebSocket ticket 是一次性且短 TTL，不能把长期 token 放进 URL。Herdr socket 断开不能把 ProductRun 标成 failed，也不能盲目重派。

### Herdr agent projection hierarchy fields

| 字段 | 语义 |
| --- | --- |
| `parent_agent_ref` | `undefined`：层级关系未接入，前端显示「层级未接入 · 不推测」；`null`：控制面明确确认没有父，前端显示「顶层」；非空字符串：指向父 `agent_ref`。不得用空字符串或 `0` 表示无父。 |
| `labels.herdr.hierarchy_diagnostic` | 仅在检测到父关系环时写入 `parent_cycle`；环上的坏边 `parent_agent_ref` 必须为 `undefined`，前端不得据此继续造树。 |

服务端优先使用 `parent_terminal_id` 解析父 Agent；若运行记录提供了明确的父 Run，也可沿已有 terminal 关系补充。没有可靠来源时保留 `undefined`，不从 worktree、branch 或显示名称猜测。父关系解析必须有环检测，不能因坏数据递归或阻塞投影。

## 数据流三：一次插件页的装载

插件页契约、注册表和两条渲染路径详见 [页面插件架构](./page-plugin.md)。服务端 manifest 校验与 enabled 投影位于 `server/src/plugins/`，Web 端注册表位于 `apps/web/src/app-shell/page-slots.ts`，路由宿主位于 `apps/web/src/pages/plugin-pages/PageHost.tsx`。

```mermaid
sequenceDiagram
    participant Author as 插件 manifest
    participant API as server plugin routes
    participant Store as PluginHost / persistence
    participant Slots as GET /v1/page-slots
    participant Registry as apps/web PageSlotRegistry
    participant Route as /p/:pluginId/:pageId
    participant Host as PageHost
    participant Block as declarative block renderer
    participant Iframe as sandbox iframe

    Author->>API: POST plugin install（tier、page_slots、permissions）
    API->>Store: validate manifest、白名单、8/32 配额、HTML 红线
    Store-->>API: installed revision
    Author->>API: enable plugin
    API->>Store: state = enabled
    Registry->>Slots: GET /v1/page-slots
    Slots->>Store: project enabled slots
    Store-->>Slots: schema、revision、slots
    Slots-->>Registry: normalize、去重、缓存或 degraded
    Registry-->>Route: resolve plugin/page
    Route->>Host: 渲染页面宿主
    alt kind = declarative
        Host->>Block: table / board / timeline / metrics / form / doc
        Block-->>Host: 未知 block 显示升级占位
    else kind = sandbox
        Host->>Iframe: srcDoc，sandbox=allow-scripts
        Host->>Iframe: postMessage data-feed（仅授权字段）
        Iframe-->>Host: postMessage intent（待宿主校验）
    end
```

页面槽超时、404、非 JSON 或 schema 不认识时只保留内置页。`allow-same-origin`、外链脚本和直连控制面 API 都不属于页面插件路径。

## 模块清单与唯一写者

| 目录/模块 | 职责 | 依赖方向 | 唯一写者归属 |
| --- | --- | --- | --- |
| `apps/web/src/App.tsx`、`app-shell/`、`pages/` | 路由、宿主壳、页面和 UI 状态消费 | → contracts / api-client / client-core / ui-kit | UI 单写者；页面实现不得跨写 server 或 packages 契约 |
| `apps/web/src/context/WorkbenchContext.tsx` | Web 工作台快照、能力和本地交互桥接 | → api-client / contracts / ui-kit | UI 单写者；只投影服务端事实，不直接改数据库 |
| `packages/contracts/src/` | 稳定 schema、类型、错误码 | → zod/标准库 | 契约先冻结；变更需兼容演进和 OpenSpec |
| `packages/api-client/src/` | 直连控制面，演示传输由 api-mocks 按需加载 | → contracts | 客户端 transport 单写者；不得生成业务真相 |
| `packages/client-core/src/` | 纯选择器、排序、命令构造和状态推导 | → contracts | domain helper 单写者；不得依赖 DOM/时钟/网络 |
| `packages/ui-kit/src/` | 共享组件、HUD、i18n、tokens 使用和可访问交互 | → contracts / tokens / React | UI kit 单写者；不得承载页面业务写入 |
| `server/src/application/` | canonical command、权限、审批、幂等和事务 | → DB、contracts/domain ports | 后端 worktree；dispatcher 是命令写入口 |
| `server/src/run-kernel/` | Run admission、状态转换、receipt、reconcile、outbox ports | → application ports / DB adapter | 后端 worktree；Run 生命周期唯一写者 |
| `server/src/brief/`、`runtime/`、`queue/` | Brief 审批/merge、runtime adapter、排队与执行调度 | → run-kernel、fleet、DB、Herdr | 后端 worktree；各自聚合写者，跨域只走 port/route |
| `server/src/fleet/`、`server/src/resident/` | machine/thread 投影、terminal ticket、WS、常驻能力 | → node/Herdr socket、DB、contracts | 后端 worktree；FleetHub/route 负责投影写入 |
| `server/src/plugins/` | plugin manifest 生命周期、page-slot 校验与投影 | → DB、contracts、Web page-slot 契约 | 后端 worktree；PluginHost 是插件状态写者 |
| `node/internal/` | `lares.node.v1` stdio、执行器、PTY、fs/git/ports/tunnel | → Go 标准库、本机资源 | node worktree；仅 node 写本机执行/遥测结果 |
| `desktop/` | MyGo 宿主、daemon、local bridge、renderer 装载 | → renderer dist、loopback server、本机 API | desktop worktree；宿主拥有本机桥接写入 |
| `fixtures/plugins/` | 示例插件 manifest/HTML | → page-slot 契约 | fixture 维护者；不能成为宿主运行时依赖 |
| `docs/`、`openspec/` | 架构、契约、验收和设计真源 | → 代码证据与 OpenSpec | 文档/spec 写者；实现状态必须引用代码/测试路径 |

「唯一写者」是 ownership 约束，不表示其他模块不能读取投影。涉及稳定 schema、API 字段、状态枚举、路由或包路径时，先冻结契约，再由对应 owner 修改实现和测试。

## 已知债务与边界

### 明确不做

| 边界 | 原因 | 代码/文档依据 |
| --- | --- | --- |
| 插件注入任意 React 组件 | 会接触宿主 context、cookie、全局状态和生命周期，破坏插件隔离 | `docs/design/page-plugin.md`、`apps/web/src/pages/plugin-pages/PageHost.tsx` |
| 将内置页整体插件化 | 核心路由、鉴权、审批、计费和错误恢复需要宿主稳定边界，插件化收益不足且回归面大 | `docs/design/page-plugin.md`、`docs/adr/0004-page-plugin.md` |
| 插件配额无限增长 | 无限页面会污染导航和扩大校验/运行隔离面；当前服务端固定单插件 8、全局 32，侧栏展示 8 | `server/src/plugins/index.ts`、`server/src/plugins/routes.ts` |
| node 开监听端口或让浏览器直连 node | node 的协议边界是 `lares.node.v1` stdio，Hub 负责 owner 和隧道 | `node/internal/proto/proto.go`、`node/internal/server/server.go` |
| 未知 Run 自动重试或把观测断线记为失败 | 可能重复产生外部副作用，必须保留原 operation identity 并 reconcile | `server/src/run-kernel/receipt-gate.ts`、`server/src/runtime/herdr-core.ts` |

### 已知妥协与待确认债务

| 妥协/债务 | 当前表现 | 原因与状态 | 核对位置 |
| --- | --- | --- | --- |
| 账本并发覆盖 | 项目验收记录将其列为现存妥协；本轮代码检索未找到可唯一指向的 ledger 模块 | 可能属于某个 usage/commerce 适配或外部账本；不能凭总览补造解决方案，待确认 | `server/src/commerce/`、`server/src/gateway/`、相关 OpenSpec 与 integration evidence |
| verify 只跑 8 个 e2e | `scripts/run-verification.mjs` 的 `e2e-axe-matrix` 固定列出 8 个 spec 文件 | 控制总时长和稳定性，不能等价于全量 e2e；其余 e2e 需单独命令验证 | `scripts/run-verification.mjs` |
| ProductRun 与 run-kernel 的统一入口 | RunKernel 具备独立生命周期/receipt ports，application dispatcher 另有 canonical receipt | 历史兼容层与多条 runtime 路径并存，统一聚合映射待确认 | `server/src/application/dispatcher.ts`、`server/src/run-kernel/`、`server/src/core.ts` |
| herdr 真实接入状态 | 支持 workspace socket、OSC 状态、events_lost 和 terminal WS，但运行时是否存在依赖本机环境 | 需要具体机器和 socket 才能证明 live observability，代码只能证明 fail-closed 路径 | `server/src/runtime/herdr-core.ts`、`server/src/runtime/herdr-workspace.ts`、`apps/web/src/pages/fleet/HerdrNativeSession.tsx` |
| 页面插件权限数据过滤 | manifest permission 白名单和声明已存在，完整 data-feed 字段过滤闭环尚未被当前测试证明 | 保持未知，不把 schema 校验写成运行时授权证明 | `server/src/plugins/index.ts`、`apps/web/src/pages/office/PluginSandboxFrame.tsx`、`openspec/changes/lares-page-plugin-v1/tasks.md` |

## 文档与核对入口

- Run 生命周期：`server/src/run-kernel/lifecycle.ts`、`receipt-gate.ts`、`ports.ts`。
- Herdr/Fleet：`server/src/fleet/threads.ts`、`ticket.ts`、`terminal-ws.ts`、`server/src/runtime/herdr-core.ts`、`apps/web/src/pages/fleet/HerdrNativeSession.tsx`、`TerminalView.tsx`。
- 插件页：`docs/architecture/page-plugin.md`、`docs/design/page-plugin.md`、`server/src/plugins/`、`apps/web/src/app-shell/page-slots.ts`、`apps/web/src/pages/plugin-pages/`。
- 全量验证入口：`scripts/run-verification.mjs`。
