# Lares (`lares-open`)

> **📢 Open-Source Notice & Frontend Rebuild Brief (2026-12)**
>
> 本仓库为 **Lares** 的干净开源发布版（已剥离旧私有提交历史，**刻意清空了旧 `apps/web/` 前端目录**，准备从零打造真正高审美、工作室级的新前端）。
>
> - ✅ **已完整保留并验证的核心能力**：控制面 `server/`（Bun + TypeScript + PGlite/PostgreSQL）、零端口 Go 节点 `node/`（`CGO_ENABLED=0`）、冻结契约 `packages/contracts/`、移动端伴侣 `apps/mobile/`、架构决策 [`docs/adr/0011-...md`](./docs/adr/0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md) 与 OpenSpec [`openspec/changes/mira-studio-v7/`](./openspec/changes/mira-studio-v7/proposal.md)。
> - 🎯 **欢迎其他 Chat Agent / 设计师 / 前端架构师直接基于本仓库调研并给出全新的 `apps/web/` 前端设计方案** → 请先阅读 [**`FRONTEND_RESEARCH_BRIEF.md`**](./FRONTEND_RESEARCH_BRIEF.md)。

---

> **面向独立开发者与超级个体（One-Person Company）的开源、本地优先「全能个人管家 & AI 员工团队」桌面客户端与控制面。**
>
> [English](./README.en.md) | [架构总览](./docs/architecture/overview.md) | [单人公司架构蓝图](./docs/architecture/one-person-company-architecture.md) | [文档索引](./docs/README.md)

Lares 是一套本地优先、可自托管的 AI 团队工作台。打开 Web vNext，先在 Bot 能力台选择能承担任务的成员，再进入编队指挥室拆解工作、核对产物。需要人来拍板的审批和执行结果未知的任务会出现在收件箱。[使用指南](./docs/USER_GUIDE_UPGRADE.md)

- **混合蜂群协作**。成员读取经过权限过滤的全局态势，Commander 协调分工与移交。共享黑板支持显式唤醒被 `@提及` 的成员，并给出逐成员入队回执。
- **一贴多链深度调研 → 个性化机会矩阵 → 零 LLM 监控哨兵 → 一键孵化数字业务**（`feat/native-research-watch-launch` 已实现）。粘贴一篇含多个项目链接的帖子，按自己的启动预算调整推荐排序。选定方向后，预览并确认要创建的目标、任务和成员，再让哨兵跟踪版本或价格变化。[操作指南](./docs/USER_GUIDE_UPGRADE.md#从多链调研到数字业务) · [交付清单](./openspec/changes/lares-native-research-watch-venture-v1/tasks.md)
- **商业模板与配置分发**。用行业模板组建研发、内容、研究或日常运营团队。Lares Packs 将角色、技能和例行任务导出为脱敏 JSON，供另一工作区预览、导入。R6 开箱引导把本机自检、团队配置和安全确认串成三步。
  官方商业 Pack 已扩至 **7 套开箱配置**。在 Indie SaaS、AI 竞品调研与内容工作室、多机家庭实验室三包基础上，新增副业调研、选品与价格哨兵、远程岗位雷达、公开数据与量化简报。[四套新增 Pack 的用途](./docs/USER_GUIDE_UPGRADE.md#四套新增商业-pack)
- **自托管与原生桌面**。MyGo 桌面宿主管理本地 PGlite 守护进程、托盘与快捷胶囊；也可部署 PostgreSQL 控制面。多机执行节点 `lares-node` 只经 stdio NDJSON 通信，零监听端口。[部署与性能](./docs/DEPLOY_AND_PERF.md)

---

## Wave P1 商业版交付进度

商业契约已于 `cc501a7` 冻结，OpenSpec 和发售资料已就绪，商业运行时待合流验收。方案覆盖 Polar 收款与 Ed25519 离线授权、每包三次免费沙箱试跑、经过出站 DLP 的交互 HTML 和可撤回链接。ROI 账本分别列出实际模型支出和估算节省，企业采购包提供当前部署的脱敏安全证据。[交付清单](./openspec/changes/lares-commercial-growth-launch-v1/tasks.md)

发售套件含中英文平台文案、30 秒演示分镜、含测量口径的竞品比较，以及五档定价和签发操作手册。[发售文案](./docs/launch/PRODUCT_HUNT_LAUNCH.md) · [对比矩阵](./docs/launch/BENCHMARK_COMPARISON.md) · [定价与授权](./docs/launch/PRICING_AND_PACKAGING.md)

## 为什么选择 Lares？

| 维度 | 传统框架（CrewAI / LangGraph） | 单体个人助手（OpenClaw / Hermes） | AI 公司控制面（Paperclip） | **Lares** |
|---|---|---|---|---|
| **交付形态** | 代码库 / SDK | CLI / IM 网关 | Web 控制面 | **原生桌面客户端（MyGo）+ Web + CLI/MCP** |
| **团队与招聘** | 代码写死角色 | 偏单体助手 | Org Chart + 招聘 + 预算 | **招聘试跑 + Org Chart + 阶段剧本 + BYOA** |
| **多机与安全** | 自行搭建 | 单机或自建网关 | 依赖外部代理 | **零端口 `lares-node` + 敏感路径硬阻断** |
| **执行可靠性** | 易静默失败/重跑 | 轻状态机 | 任务单驱动 | **RunKernel + ReceiptGate + 未知态只对账** |
| **个人资产管家** | 无 | 局部文件/记忆 | 无 | **统一只读资产总账 + Steward 定时巡检** |

---

## 仓内模块边界

```mermaid
flowchart TB
    Desktop["desktop/ (Go + MyGo 原生桌面宿主 / 胶囊 / PGlite / 文件桥)"] --> Web["apps/web/ (React 19 + Tailwind v4 工作台)"]
    Web --> Packages["packages/ (@pa/contracts, api-client, client-core, ui-kit)"]
    Packages --> Server["server/ (Bun + TS 控制面: RunKernel / Routines / Proactive / Fleet / Plugins)"]
    Server --> Node["node/ (Go 零监听端口静态节点 lares-node: PTY / FS / Ports / Tunnel)"]
```

- `server/`：唯一控制面与执行宿主（Bun + TypeScript + Drizzle ORM，支持 `PGlite` / `PostgreSQL`）。
- `node/`：Go `lares-node` 静态二进制（`CGO_ENABLED=0`，`lares.node.v1` stdio NDJSON，零监听端口）。
- `packages/`：共享只读契约与核心包（`@pa/contracts`、`@pa/client-core`、`@pa/api-client` / `@pa/api-mocks`、`@pa/ui-kit`、`@pa/tokens`、`@pa/dsh-plugin`）。
- `apps/`：Web 工作台（`apps/web`）与移动端伴侣（`apps/mobile`）。
- `desktop/`：MyGo 原生桌面宿主（`CGO_ENABLED=0`），承载本地守护进程、胶囊浮层、全局热键、opaque 文件桥与回环端口转发。

---

## Lares Web vNext（Waves 1–19+）

| 入口 | 可以完成的工作 |
| --- | --- |
| `/bots` | 256px 目录树旁是 Living Bot Capability Deck。按状态或编队筛选数字员工，打开 1:1 工作区，或从决策条前往收件箱。 |
| `/teams/:ref` | 在 Swarm Command Room 查看编队目标、角色和黑板，以站会、拆解、辩论或交接仪式推进任务。主画布旁只有一个上下文抽屉。 |
| `/stats` | 纯 SVG 经营遥测（Executive Telemetry）呈现 Token 与费用趋势、可靠性和预算预留；审计记录支持脱敏导出。 |
| `/fleet` | 检视多机运行与终端，按需打开透传；服务预览与 Hub 主站隔离。 |

R1–R5 重构将 `apps/web/src` 从 **136,850 行减至 37,054 行（减少 72.9%）**；该轮生产构建的入口 JS 为 **25.4 KiB gzip**。R6 在此基础上补齐 CLI/MCP 蜂群操作、商业 Packs 工作区与 Guided Onboarding。各入口的交付状态见变更清单。[ADR 0010](./docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md) · [Web vNext OpenSpec](./openspec/changes/lares-web-vnext-beeswarm-v1/) · [交付清单](./openspec/changes/lares-web-vnext-beeswarm-v1/tasks.md)

### 控制面与生态

- **Gemini Decision 1 多模态决策（`feat/gemini-decision-video-edit` 已实现）**。Bot、CLI 和 MCP 可按同一份素材批量判断、分类或评分。启用 `vertical_media` 后，视频裁片流程将待定镜头交给人拍板，确认后可推送到 Editroom 或导出 MP4、FCPXML、EDL。[使用指南](./docs/USER_GUIDE_UPGRADE.md#gemini-decision-1-多模态决策与视频智能裁片) · [交付清单](./openspec/changes/lares-gemini-decision-video-edit-v1/tasks.md)
- **执行底座与治理内核**：
  - 持久化 `RunKernel`、ReceiptGate、未知态 Reconcile 与 Worktree Lease；
  - `Proactive` 意图契约、四维风险评分与 7 类 Hard-Stop 检查点；
  - `Routines`（cron / once / webhook / event）、`Staged Playbook Runs`、`Run Budgets`、`Bot Templates` 与 `from-playbook`（[lares-routines-orchestration-v1](./openspec/changes/lares-routines-orchestration-v1/proposal.md)）；
  - `desktop/` MyGo 原生桌面宿主（`CGO_ENABLED=0`）、`node/` 零端口静态执行节点（`lares-node`）及声明式与沙箱页面插件系统（`server/src/plugins/`）。
- **单人公司组织、招聘与 BYOA（Implemented）**：[lares-hiring-org-v1](./openspec/changes/lares-hiring-org-v1/proposal.md)
  - `Hiring Studio` 岗位 JD 模板、候选人沙箱试跑（Trial Run）与正式录用/调岗/预算挂接（`server/src/hiring/`，`/v1/hiring/*`）；
  - `Org Chart` 静态汇报线与无环校验、Chief of Staff 目标拆解意图契约（`/v1/org/*`）与外部员工适配器 `BYOA`（`/v1/byoa/*`）。
- **个人资产总账与 Steward 巡检（Implemented）**：[lares-asset-hub-v1](./openspec/changes/lares-asset-hub-v1/proposal.md)
  - 五大只读资产域总账（工作区文件 / AI 产物知识 / 算力节点 / 模型额度 / 个人订阅账本）与敏感路径硬阻断（`server/src/assets-hub/`，`/v1/assets/*`）；
  - `Steward` 定时巡检简报、受 Proactive Hard-Stop 保护的整理提案（`/v1/steward/*`）与桌面 3 分钟首次启动向导（`/v1/onboarding/assets*`）。
- **模型、记忆与生态分发**：[lares-product-closure-v1](./openspec/changes/lares-product-closure-v1/proposal.md)
  - **BYOK 多协议模型网关与工具链**：内置 7 厂商 BYOK 网关（OpenAI / Anthropic / Google Gemini / DeepSeek / OpenRouter / Ollama / Custom）、OpenAI / Anthropic / Gemini 原生 SSE 流式传输、18 个原生与记忆工具（`server/src/runtime/native-tools.ts`）以及标准 MCP Client（stdio / HTTP，`server/src/runtime/mcp-client.ts`）；
  - **三层可编辑记忆与技能**：支持 `user_core` / `bot_core` / `episodic` 三层持久化可编辑记忆与 `SKILL.md` 技能工作室（`server/src/memory/`，`/v1/memory/*`）；
  - **Telegram 远程董事会**：支持 Webhook 与本地 `getUpdates` 长轮询双模接入、审批/告警/简报自动推送及 `/status`、`/brief`、`/approve`、`/deny`、`/ask` 回复回传（`server/src/channels/telegram.ts`，`/v1/im/telegram*`）；
  - **团队配置包与自托管分发**：`lares-packs` 一键导入/导出团队角色、技能与例行任务（`server/src/packs/`，`/v1/packs*`）；提供自托管一键部署脚本 [`install.sh`](./install.sh)、跨平台构建发布流水线 [`.github/workflows/release.yml`](./.github/workflows/release.yml) 与 Homebrew Formula [`packaging/homebrew/lares.rb`](./packaging/homebrew/lares.rb)。
- **总体架构蓝图**：[单人公司与全能个人管家架构方案](./docs/architecture/one-person-company-architecture.md) | [产品闭环 UX 设计](./docs/design/product-closure-ux.md)

---

## 快速开始

```bash
bun install
bun run build:web
bun run dev           # 启动控制面（默认 28878）
bun run dev:live      # 启动前端 Vite 热更（4238，代理到 28878）
bun run dev:mock      # 启动前端契约演示模式（?mode=mock）
bun run demo          # 内存演示控制面（只监听回环）
```

## 构建与验证

```bash
bun run typecheck
bun run lint
bun run test          # server + web/mobile/dsh-plugin + node/desktop Go 测试（无 race）
bun run build         # 构建 Web + lares-node 静态二进制
bun run build:desktop # 构建 MyGo 原生桌面端（CGO_ENABLED=0）
bun run verify        # 生成脱敏验证证据至 temp/integration-test-runs/
```

## 开源许可

本项目基于 **MIT License** 开源，详见 [LICENSE](./LICENSE)。
