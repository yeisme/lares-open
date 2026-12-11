status: draft
owner: agent/lares
updated: 2026-11-27
openspec: openspec/changes/lares-product-closure-v1

# Lares 产品闭环启用、固定通知栏与全页面 UX 架构设计

> 本文档对应 OpenSpec [lares-product-closure-v1](../../openspec/changes/lares-product-closure-v1/proposal.md)，记录经主人确认的五项产品交互决策与全站页面闭环打磨架构。

---

## 1. 已锁定的五大核心决策

1. **全局固定通知栏形态**：顶部常驻紧凑单行栏（`36px`，可一键折叠为小胶囊），左侧呈现「待拍板 / 在跑 Agent / 资产预警」，中部呈现最高优通知或操作回执（取代挤压输入框底部的报错条），右侧支持一键批准/跳转/关闭；锁屏态自动脱敏。
2. **输入栏切换运行时与模型档位作用域**：直接持久化更新当前 Bot 档案与基因，不打断进行中的 Run、下一轮生效；对尚无基因的新 Bot 自动补齐默认安全基因（`balanced_work` + `autonomy_ceiling: 1`），消除只读死胡同。
3. **本机外部运行时启用策略**：**全自动发现即启用**——本机 `PATH` 探测到 `codex` / `claude` / `gemini` / `opencode` 或本地 Ollama 存活即标为 `ready` 并进入输入栏可选列表；未安装或不可达严格 fail-closed 展示中文状态（`未安装` / `离线`），并默认隐藏未启用的模拟运行时 `rt_fake`。
4. **主动提醒策略**：**分级主动**——常规简报与动态静默落入「今天」与固定通知栏；高优事项（Hard-Stop 审批 / 预算 ≥80% / 磁盘 >85% / 7 天内订阅到期）高亮置顶固定通知栏并同步点亮 MyGo 桌面胶囊徽章，全程遵守 `quietHours` 免打扰时段。
5. **全页面闭环收口**：七大主页面（Dispatch / Bots / Teams / Work / Assets / Fleet / System）清零死空态、英文裸状态与跨页数据不同步问题。

---

## 2. 固定通知栏与分级主动数据流

```mermaid
flowchart LR
    subgraph Sources["实时信号源"]
        Q["待拍板队列\n(Intents + Runs + Steward + CoS)"]
        A["在跑 Agent 与 Herdr 线程"]
        S["Steward 资产预警\n(磁盘/预算/订阅到期)"]
        T["全局操作 Toast\n(截图/切换运行时/录用回执)"]
    end

    subgraph Bar["FixedNoticeBar (AppShell 顶部 36px 常驻)"]
        Metrics["左侧聚合胶囊\n待拍板 · 在跑 · 预警"]
        Ticker["中部单行主提示\n高优置顶 / 操作回执"]
        Actions["右侧操作\n批准 · 查看 · 折叠胶囊"]
    end

    subgraph Desktop["MyGo 桌面宿主联动"]
        Capsule["desktop/capsule.go\n高优审批徽章 (遵守 quietHours & 锁屏脱敏)"]
    end

    Q --> Metrics
    A --> Metrics
    S --> Metrics
    Q --> Ticker
    S --> Ticker
    T --> Ticker
    Bar -->|桌面态且非静默| Capsule
```

---

## 3. 运行时全自动发现与输入栏直切链路

```mermaid
sequenceDiagram
    participant Host as 本机环境 (PATH / Ollama)
    participant Probe as server/src/runtime/probe & drivers
    participant Picker as RuntimeModelPicker (输入栏)
    participant BotAPI as ControlPlane Bot & Genome Store
    participant Bar as FixedNoticeBar

    Host->>Probe: 自动扫描 codex/claude/gemini/opencode/ollama
    Probe-->>Picker: 返回真实状态 (存活/已装=ready, 缺失=not_installed)
    Note over Picker: 全中文化状态，隐藏 disabled 的 rt_fake
    Picker->>BotAPI: 用户点选 ready 运行时或模型档位
    alt Bot 尚无基因配置
        BotAPI->>BotAPI: 自动补齐默认安全基因 (balanced_work, ceiling=1)
    end
    BotAPI-->>Picker: 持久化落盘成功（不中断当前在跑 Run）
    Picker->>Bar: 推送「已切换运行时/模型档位，下一轮生效」
```

---

## 4. 全站七大页面 UX Review 清单（Wave 7 验收基准）

| 页面 | 当前痛点 | 收口动作 |
|---|---|---|
| **今天 (`Dispatch`)** | 16:22 仍写死「早上好」；简报显示 0 项空洞 | 动态时段问候 + 聚合待拍板/例行/五大资产/Herdr 线程实时简报 + 快捷动作胶囊 |
| **Bots (`BotsPage` / `BotChat`)** | 输入栏运行时只读且英文裸词；无基因不能改档位；录用后需手动刷新 | 运行时 & 模型档位直接可切；全中文状态；录用自动刷新并支持「立即对话」 |
| **Teams (`TeamsOverview`)** | 缺少直达 Org Chart 与从剧本快速建队的醒目入口 | 串联组织架构图与一键从剧本创建单人公司团队 |
| **工作 (`QuestsPage`)** | 批准总管计划后例行列表需手动刷新 | 审批通过回调同步刷新例行排班与固定通知栏待拍板计数 |
| **资料 (`LibraryPage` / `AssetHubPanel`)** | 资产同步/提案审批后未联动顶部通知栏 | 同步与审批结果即时广播至固定通知栏并更新预警计数 |
| **机群 (`FleetPage`)** | 线程操作区与 Bot 归属视图可进一步保持一致 | 确保机群页与 Bots 页共享一致的 `binding_source` 归属展示与全高 TUI 比例 |
| **系统 (`SystemPage`)** | 看不到本机所有运行时真实安装与探测状态 | 新增 `RuntimeActivationPanel`（内置 + BYOA 一览与一键重新探测） |

---

## 5. 实施波次与验收门禁

按 [tasks.md](../../openspec/changes/lares-product-closure-v1/tasks.md) 分三路零冲突并行落地（P1 固定通知栏、P2 运行时全自动启用与输入栏直切、P3 真实每日简报与全页面闭环），统一验收门禁：
- `node scripts/check-ui-selectors.mjs`（0 裸选择器、0 硬编码 hex）
- `node scripts/check-docs.mjs` 与 `openspec validate lares-product-closure-v1 --strict --no-interactive`
- `bun run typecheck && bun run lint && bun run test`（严禁 `-race`）
- `bun run build:web && bun run build:desktop`
