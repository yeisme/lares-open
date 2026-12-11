status: frozen
owner: agent/lares
updated: 2026-11-27
openspec: openspec/changes/lares-hiring-org-v1

# Lares 单人公司与全能个人管家演进架构方案

> 本文是面向 **独立开发者 / 超级个体（One-Person Company）** 定位的架构设计真源。
> 截至 **2026-11-27（Waves 1–13）**，下文中的招聘/组织/BYOA（`lares-hiring-org-v1`）、个人资产总账与 Steward 巡检（`lares-asset-hub-v1`）及产品闭环能力（`lares-product-closure-v1`）均已在仓内落地实现（Implemented）。

---

## 1. 产品定位与核心设计原则

Lares 的目标定位是：**运行在你自己设备上的「全能个人管家 + 单人 AI 公司」桌面客户端**。

为区别于纯聊天套壳、纯开发者框架与无护栏的自治脚本，架构遵循五条硬原则：

1. **Local-First 桌面优先**：核心数据默认落在本机（`desktop/` 托管 PGlite + loopback 控制面），零遥测、断网可读、支持本地模型；同时可无缝连接远端控制面与多台 `lares-node`。
2. **Board Governance（董事会治理）**：用户是唯一的 Owner / Board。平时由 Chief of Staff（总管）与专业员工按 Routine 和 Playbook 自主推进；所有**首次外写、危险动作、预算红线、阶段闸门、完工验收**必须显式交由人类拍板或留存 `CompletionEvidence`。
3. **BYOA（Bring Your Own Agent）开放雇佣**：不把用户锁死在单一推理循环，允许把 Claude Code、Codex、OpenClaw、Hermes、Gemini CLI、Ollama 本地模型等以统一 Adapter 契约雇佣为正式或外包员工，统一纳管其预算、审批与审计轨迹。
4. **单一调度与执行内核（不造第二套队列）**：所有自主工作（含资产巡检、总管排班、阶段接力）一律复用 `RoutineService` → `ControlPlane` → `RunKernel`（ReceiptGate + Reconcile）单链路，严禁各业务模块私自 `setInterval` 启动 Run。
5. **Read-Only-First 资产安全红线**：个人资产与资源接入默认**只读索引**；`.ssh/`、`.env*`、`*.pem`、`*.key` 等敏感路径在 `lares-node` 与 `desktop/localbridge` 边界硬阻断；任何整理/清理/变更动作只能以**提案（Proposal）**形式提交审批，通过后才执行。

---

## 2. 系统五层演进架构

```mermaid
flowchart TB
    subgraph L1["L1 客户端体验层（desktop/ MyGo + apps/web 5+1 IA & Pane 工作台）"]
        Capsule["全局热键胶囊 & FixedNoticeBar（36px 顶部固定通知栏 / 审批徽章）"]
        Dispatch["今天 / Dispatch（董事会收件箱 + 动态时段真实每日简报）"]
        BotsTeams["Bots & Teams（VS Code×Claude Pane 工作台 / Hiring Studio / Org Chart）"]
        Work["工作 / Quests（Goals + Routines + Staged Playbooks + 工坊）"]
        Assets["资料 / Assets（五大只读个人资产总账 + Steward 巡检提案）"]
    end

    subgraph L2["L2 组织、个人管家与生态能力层（server/ 已落地实现）"]
        Hiring["Hiring & Roster Service\n(server/src/hiring/: JD / Trial Run / 录用 / ROI) [Implemented]"]
        Org["Org Chart & Chief of Staff\n(汇报线 / 目标拆解 / 意图契约生成) [Implemented]"]
        AssetHub["Asset Registry & Collectors\n(server/src/assets-hub/: 五大只读资产总账) [Implemented]"]
        Steward["Steward & Memory & Packs\n(Patrol / 3-Tier Memory & SKILL.md / lares-packs) [Implemented]"]
    end

    subgraph L3["L3 自主编排、通道与模型网关层（server/ 已落地实现）"]
        Routines["Routines & Staged Orchestrator\n(cron / once / webhook / event / 预算熔断) [Implemented]"]
        Proactive["Proactive Governance\n(意图契约 / 四维风险 / 7 类 Hard-Stop) [Implemented]"]
        Gateway["7-Provider BYOK & SSE + Telegram Board\n(18 原生工具 / MCP Client / Webhook+长轮询) [Implemented]"]
        Plugins["Page Plugins\n(声明式与沙箱扩展页) [Implemented]"]
    end

    subgraph L4["L4 工业级执行内核（server/ 已落地实现）"]
        Dispatcher["Application Dispatcher (Owner / Auth / Idempotency)"]
        Kernel["RunKernel + ReceiptGate + Reconcile + Worktree Lease"]
        Fleet["Fleet Hub + Terminal WS + Usage Ledger"]
    end

    subgraph L5["L5 边缘节点与外部运行时"]
        Node["lares-node (Go 零监听端口 stdio NDJSON)"]
        BYOA["BYOA & 自动发现本机运行时 (Claude Code / Codex / Gemini / OpenCode / Ollama) [Implemented]"]
        LocalBridge["desktop/localbridge (Opaque 本机文件桥与端口桥)"]
    end

    L1 --> L2
    L1 --> L3
    L2 --> L3
    L3 --> L4
    L4 --> L5
```

---

## 3. 核心业务数据流

### 3.1 数据流 A：招聘员工 → 面试试跑 → 录用入职（`lares-hiring-org-v1`）

```mermaid
sequenceDiagram
    participant User as Owner (Board)
    participant UI as Hiring Studio (apps/web)
    participant Hiring as HiringService (server)
    participant Kernel as RunKernel (Sandbox/Read-Only)
    participant Budget as BudgetService

    User->>UI: 选择岗位模板或输入自然语言 JD + 选择执行引擎(BYOA)
    UI->>Hiring: POST /v1/hiring/candidates (Idempotency-Key)
    Hiring-->>UI: candidate_ref (status = candidate)
    User->>UI: 点击「面试试跑 (Trial Run)」
    UI->>Hiring: POST /v1/hiring/candidates/:ref/trial
    Hiring->>Kernel: 以只读/沙箱策略启动受限 Trial Run
    Kernel-->>Hiring: TrialReceipt (输出产物 + 耗时 + Token/Run 成本)
    Hiring-->>UI: 展示面试成绩单与样题产出
    User->>UI: 点击「正式录用 (Hire)」并确认汇报上级与月度预算
    UI->>Hiring: POST /v1/hiring/candidates/:ref/hire (manager_bot_ref, budget)
    Hiring->>Hiring: 校验汇报线无环 + 创建/激活 Bot 档案
    Hiring->>Budget: 写入初始 Bot Run/Cost 预算上限
    Hiring-->>UI: 正式员工入职，出现在 Org Chart 与可派单花名册
```

### 3.2 数据流 B：Chief of Staff 自主排班与团队接力

```mermaid
sequenceDiagram
    participant User as Owner (Board)
    participant CoS as Chief of Staff Agent
    participant Proactive as Proactive Intent & Risk
    participant Routines as RoutineService & Staged Orchestrator
    participant Workers as 专职员工 / BYOA 节点

    User->>CoS: 下达高层目标（如“每周调研竞品并巡检两台服务器”）
    CoS->>Proactive: 生成《意图契约》（目标/范围/排除项/预算估算/拟建 Routine 与 Playbook）
    Proactive-->>User: 推送至「今天 / 胶囊」等待董事会批准
    User->>Proactive: 批准意图契约（带 digest 与 revision）
    Proactive->>Routines: 落地 Routine 与 Staged Playbook 定义
    loop 定时或事件触发
        Routines->>Workers: 按阶段派单（附上一阶段交接包 + worktree 隔离策略）
        alt 命中 7 类 Hard-Stop 或预算 >= 80%
            Workers-->>User: 暂停并冒泡检查点至收件箱
        else 正常阶段完成
            Workers-->>Routines: 返回 Receipt 与阶段产物
        end
    end
    Routines-->>User: 汇总 CompletionEvidence 交付至「今天」
```

### 3.3 数据流 C：Steward 资产管家主动巡检与整理提案（`lares-asset-hub-v1`）

```mermaid
sequenceDiagram
    participant Routine as RoutineService (定时触发)
    participant Steward as Steward Patrol Service
    participant Collectors as 只读 AssetCollectors (LocalBridge / Fleet / Usage / Subscriptions)
    participant Registry as AssetRegistry (DB)
    participant Inbox as Attention Inbox (Board)

    Routine->>Steward: 触发每日/每周巡检 slot（幂等）
    Steward->>Collectors: 并发拉取只读快照（硬阻断敏感路径）
    Collectors-->>Steward: 文件索引 / 节点遥测 / Token 成本 / 订阅到期清单
    Steward->>Registry: 增量 upsert 资产总账与健康评分
    Steward->>Steward: 检测异常（磁盘 >85% / 预算 >80% / 7天内到期 / 冗余大文件）
    Steward->>Inbox: 投递《资产健康简报》与只读告警
    opt 需要写操作（清理临时目录 / 停用闲置端口 / 暂停超支 Bot）
        Steward->>Inbox: 创建受 Proactive Hard-Stop 保护的《整理行动提案》
        Note over Inbox: 未经 Owner 显式批准绝不执行外写
    end
```

---

## 4. 与现有 5+1 信息架构的融合边界

严格遵守 [ADR 0001（信息架构单一真源）](../adr/0001-ia-single-source.md) 与 [ADR 0003（Workbench 转正范围）](../adr/0003-workbench-fate.md)，**不新增第七个主侧栏导航项**，所有新能力增量挂接在既有场景下：

| 现有主侧栏 | 既有能力 | 本架构增量承载 |
|---|---|---|
| **今天 (`dispatch`)** | 统一收件箱、待办与审批 | 升级为 **董事会收件箱**：承接面试录用审批、Chief of Staff 意图契约、Steward 每日资产简报与整理提案 |
| **Bots (`bots`)** | 单体 Bot、模板、机群 | 新增 **招聘大厅（Hiring Studio）** 入口、面试试跑成绩单、员工薪资预算与 BYOA 运行时绑定 |
| **Teams (`teams`)** | 多 Bot 编队与剧本 | 新增 **组织架构图（Org Chart）** 视图（消费 `manager_bot_ref` 与 `parent_agent_ref`）、部门绩效与成本汇总 |
| **工作 (`quests`)** | 目标、工坊、例行任务、插件页 | 转正 `Routines` 默认开启；展示 Chief of Staff 拆解的目标—例行—阶段剧本全链路 |
| **资料 (`assets`)** | 产物与媒体库 | 升级为 **个人资产与资源总账（Asset & Resource Hub）**：四类只读资产分页（工作区与知识 / 算力与端口 / 额度与成本 / 订阅与自定义账本）+ Steward 巡检视图 |
| **设置 (`system`)** | 系统与统计 | 新增桌面首次运行「3 分钟雇佣创始 3 人团队」重入入口、BYOA 外部适配器配置与敏感路径白/黑名单只读审计 |

---

## 5. 唯一写者边界与已落地模块映射

遵循 [系统架构总览](./overview.md) 与 `yeisme-evolutionary-change-policy`：

- **禁止破坏既有接口形状**：`/v1/bots`、`/v1/agent-teams`、`/v1/inbox` 的既有字段保持只增不删；增量能力使用独立路由域并统一 `{ items, total }` 信封：
  - 招聘、组织与 BYOA：`/v1/hiring/*`、`/v1/org/*`、`/v1/byoa/*`
  - 个人资产总账、Steward 与首跑引导：`/v1/assets/*`、`/v1/steward/*`、`/v1/onboarding/assets*`
  - 闭环与生态增量：`/v1/memory/*`、`/v1/packs*`、`/v1/im/telegram*`、`/v1/brief*`、`/v1/byok/*`、`/v1/mcp-client/*`
- **单一事实写者（已落地模块）**：
  - `server/src/hiring/`：候选人、试跑记录、雇佣状态机、Org Chart 无环汇报线与 BYOA 适配器唯一写者；录用时通过 `ControlPlane` / `BudgetService` 端口写入。
  - `server/src/assets-hub/`：`AssetRegistry`、`SubscriptionStore`、`AssetCollectorManager` 与 `StewardPatrolService` 唯一写者；采集器全部只读，整理动作必须经审批提案。
  - `server/src/routines/`：唯一允许按时间/事件启动 Run 的调度写者；Steward 巡检与 Chief of Staff 周期工作一律登记为 Routine。
  - `server/src/memory/` & `server/src/packs/`：三层可编辑记忆（`user_core` / `bot_core` / `episodic`）、`SKILL.md` 技能与 `lares-packs` 团队配置包导入导出唯一写者。
  - `server/src/channels/telegram.ts` & `server/src/steward/`：Telegram 远程董事会（Webhook + `getUpdates` 长轮询 + `/ask` 转交）与 7 厂商 BYOK 网关 / 多协议 SSE 流式执行写者；配合 `server/src/runtime/native-tools.ts`（18 个原生工具）与 `server/src/runtime/mcp-client.ts`（标准 MCP Client）。
  - `apps/web/src/app-shell/FixedNoticeBar.tsx` & `apps/web/src/pages/bots/PaneLayoutControls.tsx`：36px 顶部固定通知栏与 VS Code × Claude Desktop Pane 工作台布局壳。
- **能力位开关（默认启用，支持 Fail-Closed 降级关闭）**：
  - `LARES_HIRING_ORG_ENABLED`（设为 `false`/`0` 时 `/v1/hiring/*`、`/v1/org/*`、`/v1/byoa/*` 返回 503）
  - `LARES_ASSET_HUB_ENABLED`（设为 `false`/`0` 时 `/v1/assets/*`、`/v1/steward/*`、`/v1/onboarding/assets*` 返回 503）

---

## 6. 分阶段交付状态（Waves 1–13）

| 阶段 | 状态 | 核心交付 | 对应规格 / 文档 | 关键落地路径 |
|---|---|---|---|---|
| **Phase 0（底座收口）** | **Implemented** | 开源就绪、持久化 RunKernel、Routines 默认开启与恢复门禁 | [后端下一步计划](./backend-plan.md)、[lares-routines-orchestration-v1](../../openspec/changes/lares-routines-orchestration-v1/proposal.md) | `server/src/run-kernel/`、`server/src/routines/` |
| **Phase 1（组织与招聘）** | **Implemented** | Hiring Studio、试跑成绩单、Org Chart 无环汇报线、BYOA 与 Chief of Staff 拆解 | [lares-hiring-org-v1](../../openspec/changes/lares-hiring-org-v1/proposal.md) | `server/src/hiring/`、`apps/web/src/pages/bots/HiringStudioPanel.tsx`、`OrgChartPanel.tsx` |
| **Phase 2（资产与管家）** | **Implemented** | 五大只读资产总账、敏感路径阻断、Steward 定时巡检与桌面 3 分钟引导 | [lares-asset-hub-v1](../../openspec/changes/lares-asset-hub-v1/proposal.md) | `server/src/assets-hub/`、`apps/web/src/pages/library/` |
| **Phase 3（产品闭环与生态分发）** | **Implemented** | Pane 工作台、FixedNoticeBar、自动发现运行时、7 厂商 BYOK+SSE、18 原生工具+MCP、3 层记忆+SKILL.md、Telegram 远程董事会、`lares-packs`、一键安装与发布 CI | [lares-product-closure-v1](../../openspec/changes/lares-product-closure-v1/proposal.md)、[产品闭环 UX 设计](../design/product-closure-ux.md) | `server/src/steward/`、`server/src/memory/`、`server/src/packs/`、`server/src/channels/telegram.ts`、`install.sh`、`.github/workflows/release.yml`、`packaging/homebrew/lares.rb` |
