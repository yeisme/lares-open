# Mira Studio v7 设计

## 壳层几何与状态所有权

桌面壳层由三条固定区域组成：顶部 32px 空拖拽条、钉在顶缘的 40px 左胶囊与右胶囊，以及自 `y = 40` 起的 `TwoSlotStage` 主画布。左胶囊承载 ADR 0009 的 `5+1` 导航与 `ShellMode` 切换，右胶囊承载 8 个工作区工具，两者目的地两两不相交。壳层只保存 `shellMode` 与当前工具两个 UI 状态；路由、会话、配额与编排数据的权威状态仍在控制面，Web 通过 DOM-free 的 `@pa/client-core` 订阅同一条常驻 SSE。[ADR 0011](../../../docs/adr/0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md)

```mermaid
flowchart TB
    Drag["capsule-drag-bar · 32px · 空"] --> Left["capsule-left · 40px · nav-* + shell-mode-switch"]
    Drag --> Right["capsule-right · 40px · tool-* ×8"]
    Left --> Mode{"ShellMode"}
    Mode -->|bots| Bots["Mira Bots · TwoSlotStage"]
    Mode -->|herdr| Herdr["Alma-Herdr · herdr-transcript"]
    Right --> Tools["ide / git / studio / media / swarm / quota / machines / herdr"]
    Tools --> Bots
    Herdr -->|terminal-flip 懒加载| Xterm["pages/fleet/TerminalView"]
```

## Alma-Herdr 转录流

控制面把 PTY 事件归并为两类投影：步骤披露（`TranscriptStepDisclosure`）按顺序追加到 `herdr-transcript`，交互式提示（`InteractiveCliPrompt`）挂起当前步骤并等待一键回答。数字键 `1`、`2`、`3` 按 `options` 顺序映射，`Escape` 等价于关闭；回答以 `prompt_id` 幂等回传，重复回答返回原回执。终端模块只在用户点击 `terminal-flip` 后进入网络日志，未翻转的会话不得请求 `@xterm/xterm` 分块。

```mermaid
sequenceDiagram
    participant N as lares-node PTY
    participant S as 控制面
    participant W as Alma-Herdr 视图
    N->>S: 原始终端输出
    S->>W: herdr-step（折叠，label/detail/elapsed_ms）
    N->>S: 交互式提示
    S->>W: cli-prompt（options，default_index）
    W->>W: 等待 1 / 2 / 3 / Escape
    W->>S: 回答（prompt_id，幂等）
    S->>N: 注入回答
    W->>W: 点击 terminal-flip 后才懒加载 xterm
```

## 能力诚实的编排

编排入口的能力口径由 `supportsNativeSwarm(runtime)` 决定，服务端与 UI 共用同一判定。`ExclusiveSwarmBoard` 在 schema 层只接受 `agy | kimi`；其余运行时看到禁用的群集入口与原因文案，默认进入 `SubagentNode` 执行树，深度限定在 1 到 2。`/btw` 走独立的一次性通道，响应的 `pollutes_main_context` 是字面量 `false`，因此旁路问答不进入主会话消息序列，也不计入 `ContextXRay`。ADR 0010 的 `wake_mentions` 四重护栏保持不变，本变更不新增唤醒路径。

```mermaid
flowchart LR
    R["运行时选择"] --> C{"supportsNativeSwarm?"}
    C -->|agy / kimi| SW["原生 Swarm · ExclusiveSwarmBoard"]
    C -->|其他 5 个| DIS["swarm-launch 禁用 + 原因"]
    SW --> TREE["SubagentNode 树 depth 1..2"]
    DIS --> TREE
    TREE --> BTW["/btw · BtwEphemeralRequest"]
    BTW --> ANS["pollutes_main_context = false"]
```

## 配额、文件访问与四支柱

配额面板只渲染 `NativeAgentQuotaSnapshot`，每个运行时一行且恰好 7 行；探测失败的行标注来源并显示未知，不显示为零。面板不请求任何第三方网关，也不含升级或购买控件。

Owner 文件访问在会话鉴权为 Owner 时放行 `.env*` 与 `~/.ssh/config`，前端同时打开录屏遮罩；导出与公开分享继续走 DLP。路径守卫在内核系统路径与空字节注入上无条件拒绝，设备锁定态返回 `423 Locked`。

四支柱共享同一约束：代码、Diff 与富文本均以原生元素渲染，编辑能力限于契约已定义的内联写入与块操作。Git 的危险动作必须携带 `confirmed_by_owner: true`，Worktree 租约状态全程可见。富文本保持源码态与块态一一对应。媒体顶层固定 6 类目，契约枚举中的 `html` 与 `model3d` 归入其他溢出桶，注册表不受影响。

```mermaid
flowchart TB
    subgraph Pillars["四支柱 · 零重型壳"]
        IDE["ide-workbench · QuickOpen / Search / Outline / Diagnostics"]
        GIT["git-workbench · Changes / Graph / Branches / Stash / Worktree"]
        STUDIO["studio-workbench · raw_markdown <-> blocks"]
        MEDIA["media-workbench · 6 类目 + 其他"]
    end
    IDE -->|is_sensitive_config| MASK["owner-file-mask"]
    IDE -->|/etc/shadow · /proc| BLOCK["owner-file-blocked"]
    GIT -->|危险动作| CONF["GitDangerousActionConfirm"]
```

## 失败恢复

壳层状态丢失时回到 Mira Bots 模式与 `/bots`，不影响控制面数据。Alma-Herdr 提示在页面刷新后以 `prompt_id` 重新对账，已回答的提示不重复挂起。配额快照按 `generated_at` 展示时效，过期快照标注陈旧而不是清零。编排树节点状态为 `failed` 时保留 `result_summary` 供复盘，不自动重试。
