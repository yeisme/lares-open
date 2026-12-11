status: frozen
owner: agent/lares
updated: 2026-12-09
openspec: openspec/changes/lares-web-vnext-beeswarm-v1

# Lares 文档索引

本文是 Lares 文档的单一真源入口。正文按架构、设计、开发、交接、部署和质量证据归档；新增或迁移 Markdown 后，必须在本索引登记，并运行 `node scripts/check-docs.mjs`。每条记录都说明何时更新，避免规格、实现证据和历史交接分叉。

Web vNext 的当前规范和 R1–R6 交付状态见 [OpenSpec 变更](../openspec/changes/lares-web-vnext-beeswarm-v1/) 与[任务清单](../openspec/changes/lares-web-vnext-beeswarm-v1/tasks.md)。

## 架构与 ADR

- [ADR 0001：信息架构单一真源](./adr/0001-ia-single-source.md)：D1-A 取舍、拒绝两套 IA 并存。何时更新：导航层级、Workbench 视角或信息架构归属改变。
- [ADR 0002：唯一强调色](./adr/0002-accent-color.md)：#0A84FF 的使用边界与 Agent 身份色边界。何时更新：颜色令牌、选中态或状态色语义改变。
- [ADR 0003：Workbench 转正范围](./adr/0003-workbench-fate.md)：仅 `/workbench` 转正，不改 SCENES。何时更新：Workbench 入口、发布范围或场景边界改变。
- [ADR 0004：页面插件](./adr/0004-page-plugin.md)：声明式页、沙箱页和安全边界。何时更新：插件能力、权限、配额或沙箱策略改变。
- [ADR 0005：Agent Team UX](./adr/0005-agent-team-ux.md)：角色泳道、陈旧 Run 对账和 TUI 逃生口。何时更新：编队交互、状态恢复或终端降级策略改变。
- [ADR 0006：CI 四层分层](./adr/0006-ci-layering.md)：fast / test / e2e / build 的内容、超时与顺序理由。何时更新：CI 分层、超时或执行顺序改变。
- [ADR 0007：agent 走 PR](./adr/0007-agent-pr-flow.md)：为什么 develop 受保护、agent 不直推。何时更新：分支保护、PR 入口或证据要求改变。
- [ADR 0008：失败分类判据](./adr/0008-failure-classification.md)：负载假失败与真回归用单跑一次区分的依据和边界。何时更新：判据、实测依据或分类脚本行为改变。
- [ADR 0009：5+1 信息架构收敛与 Herdr 双模式导航](./adr/0009-ia-5-plus-1-convergence.md)：取代旧版工坊/6+1 侧栏，锁定 `inbox / bots / agents(含 automation) / connectors / assets + system` 5+1 导航、`/fleet` 上下文模式与路由迁移/回滚策略（默认落点与壳层演进见 ADR 0010）。何时更新：主侧栏槽位、移动端 Dock 或 `/fleet` 模式边界改变。
- [ADR 0010：Web vNext 目录树壳层、双槽固定画布与混合蜂群架构](./adr/0010-web-vnext-directory-tree-and-beeswarm.md)：局部修订 ADR 0009 确立 Web 默认落点 `/` -> `/bots`（保留 `/inbox` 为槽位 #1 与 `desktop/capsule.go` 默认 `"/inbox"`），锁定单一 256px 目录树侧栏（`nav-*`/`tree-*`）+ 双槽固定画布、`GET /v1/swarm/situational-brief` 混合蜂群态势脉搏与 `wake_mentions` 护栏，以及 Web Clean-Slate 删减与 E2E 覆盖替代策略。何时更新：Web 默认入口、目录树/双槽画布结构、混合蜂群协议护栏或前端删减/替代门禁改变。
- [ADR 0011：Mira Studio v7 悬浮胶囊壳层与能力诚实多 Agent 架构](./adr/0011-mira-studio-v7-floating-capsule-and-capability-honest-agents.md)：锁定 32px 空拖拽条 + 40px 左右悬浮胶囊、AGY/Kimi 独占 Swarm、Subagent 树与 `/btw`、纯 7-Agent 原生配额与四根工作台支柱。何时更新：悬浮胶囊边界、能力诚实策略或工作台支柱增减。
- [ADR 0012：Web 前端从零重构 — Graphite 工程工作室](./adr/0012-web-ground-up-reboot-graphite-studio.md)：确立清空旧 `apps/web/` 后从零按 Graphite 设计系统、`GET /v1/ui/events` 唯一 SSE、配额未知不归零、零重型壳与 M0-M8 分阶段视觉矩阵重建新前端。何时更新：前端壳层、SSE 规范、配额测量语义或阶段验收矩阵改变。
- [系统架构总览](./architecture/overview.md)：客户端、桌面、服务端、共享包、node 分层和主数据流。何时更新：顶层模块边界、核心数据流或唯一写者改变。
- [单人公司与全能个人管家演进架构方案](./architecture/one-person-company-architecture.md)：面向独立开发者/超级个体的五层演进架构、招聘/排班/资产巡检数据流、5+1 IA 融合边界与分阶段路线。何时更新：单人公司演进边界、核心数据流或阶段路线改变。
- [2026-11-27 lares-node 长跑实测](./architecture/node-soak-2026-11-27.md) 记录 Native PTY、WebSocket 和 transcript 负载下的逐 30 秒采样。复核该次运行时查阅。
- [桌面宿主（Go + MyGo）](./architecture/desktop-host.md)：桌面壳技术栈、安全边界、服务器选择、Tauri 历史与命名债。何时更新：宿主职责、构建方式或边界改变。
- [后端下一步计划](./architecture/backend-plan.md)：后端现状证据、缺口、优先级和验收出口。何时更新：后端模块边界、缺口判定或计划顺序改变。
- [页面插件架构](./architecture/page-plugin.md)：宿主壳、PageSlotRegistry、渲染路径和生命周期。何时更新：插件分层、数据流、生命周期或页面边界改变。
- [主动 Agent 字段映射](./architecture/proactive-field-map.md)：计划字段与主仓真实投影的差异、缺省和三态规则。何时更新：主动 Agent 字段、投影或降级语义改变。
- [Lares 与 Herdr 双产品独立演进及显式桥接架构设计](./architecture/lares-herdr-dual-product-architecture.md)：Lares 控制面与 Herdr 执行层正交解耦、`FleetHub -> lares-node` 单通道桥接、协议对齐与独立降级矩阵。何时更新：双产品边界、桥接契约或 `lares-node` / Herdr 适配规范改变。
- [Lares 全仓冗余清理决策矩阵、通用 Agent 生产短板补齐与分期实施路线图（R3）](./architecture/lares-cleanup-and-production-roadmap.md)：5+1 IA 收敛、全仓保留/合并/降级/下线清单、8 项通用 Agent 生产短板设计与 P0–P4 验收门禁。何时更新：清理裁决、生产短板模型或 P0–P4 里程碑与门禁改变。
- [Lares Wave 15+ 生产级演进方案与分波次实施排期](./architecture/lares-wave15-plus-production-plan.md)：基于 `origin/develop@a2afc3a` 的 Wave 14 基线核验、剩余 P0–P4 四大方向技术方案与 Wave 15A–18 写域/门禁排期。何时更新：Wave 15+ 波次顺序、写域边界或验收门禁改变。

## Workbench 与设计

- [Workbench 信息架构](./design/workbench-ia.md)：三栏职责、L1–L3 映射、三镜头、事件物理量、hover 溯源和 null 规则。何时更新：镜头、事件映射、溯源合同或空值规则改变。
- [Workbench API](./design/workbench-api.md)：工作台控制面接口和事件投影。何时更新：接口、事件或投影形状改变。
- [Workbench 收口方案](./design/workbench-completion-plan.md)：四波执行顺序、验收和不做清单。何时更新：Workbench 波次、任务排序或收口边界改变。
- [Agent Team UX 设计规范](./design/agent-team-ux.md)：编队、herdr 会话、浮层、密度和节奏。何时更新：UX 规格冻结、研究吸收或交互合同改变。
- [页面插件设计](./design/page-plugin.md)：Page Slots 契约、校验红线、前端降级和侧栏规则。何时更新：插件契约字段、校验规则或降级行为改变。
- [设计令牌](./design/tokens.md)：色彩、材质、字号和动效令牌。何时更新：令牌增删、语义或来源改变。
- [共享 UI 壳 v2](./design/shared-shell-v2.md)：共享 UI 状态与交互语义。何时更新：共享 UI 壳改变。
- [工作台删泳道](./design/workbench-nolane-v1.md)：镜头收窄、默认改园区、旧深链回落。何时更新：工作台镜头集合改变。
- [工作台统一美化 A-1](./design/workbench-unify-a-1.md)：删冗余、状态同源、队列三列、token 统一。何时更新：工作台外观规范改变。
- [工作台镜头合并](./design/workbench-lenses-merge-1.md)：交织并入节拍、园区+节拍双镜头与零 pane 空态。何时更新：时间维镜头或空态契约改变。
- [agy 工作台改造方案](./design/agy-plan/workbench-redesign-plan.md)：逐条丑点、三方案对比、押方案 A 与施工清单。何时更新：仅在设计依据追溯时查看。
- [agy 交织/节拍方案](./design/agy-plan/lenses-loom-rhythm.md)：合并判断、空态两版式、有数据态规格。何时更新：仅在设计依据追溯时查看。
- [UI 页面审计 v2](./design/ui-audit-v2.md)：逐页面功能、状态、可访问性和优先级审计。何时更新：页面或验收改变。
- [Workbench/Dispatch/Bots UI v2](./design/ui-wave-workbench-dispatch-v2.md)：P0 页面簇证据。何时更新：页面簇改变。
- [Agents/Cockpit/Fleet UI v2](./design/ui-wave-agents-cockpit-fleet-v2.md)：P1 控制台证据。何时更新：页面簇改变。
- [Commerce/Media UI v2](./design/ui-wave-commerce-media-v2.md)：quote、entitlement、packs 与 media 证据。何时更新：资源页面改变。
- [System/Guide/Plugin UI v2](./design/ui-wave-system-guide-plugin-v2.md)：插件安装、Guide 与沙箱证据。何时更新：扩展流程改变。
- [2026-11-21 Web 视觉审查](./design/visual-review-2026-11-21.md)：真实浏览器逐屏问题、证据和优先级。何时更新：完成新一轮视觉走查或修复复核。
- [OpenSpec 收口状态（历史）](./design/spec-status-2026-11-21.md)：2026-11-21 的规格条目裁决快照。何时更新：只在需要追溯历史裁决时查看。
- [OpenSpec 第二轮对账](./design/spec-status-2026-11-23.md)：最新条目裁决、已完成补勾、待验证项和剩余真活。何时更新：条目完成、作废或验收门禁改变。
- [2026-11-24 Web UI 打磨记录](./design/ui-polish-2026-11-24.md)：A–I 与移动端 390（E 批次）UI 打磨及 bots 测试稳定性修复归档、验收口径与复盘教训。何时更新：后续新增 UI 打磨批次或变更设计/测试基线时。
- [Lares 终端、五页 UI 与 E2E 收口](./design/terminal-ui-e2e-closeout-2026-11-26.md)：PTY、原生 Chat、五页图表、Herdr 边界及全量 E2E 证据。何时更新：复核本轮终端或质量基线时。
- [产品闭环启用、固定通知栏与全页面 UX 设计](./design/product-closure-ux.md)：36px 顶部固定通知栏、本机运行时全自动发现即启用、输入栏直切运行时与模型档位、动态时段真实每日简报及七大主页面闭环打磨清单。何时更新：通知栏形态、运行时启用策略、简报聚合字段或全页 UX 收口改变。
- [Lares 与 Herdr 2026 实时市场调研与竞品对标分析](./design/lares-herdr-market-research-2026.md)：OpenClaw、Cindy、Hermes、Orca、T3、Claude Desktop、Linear、Raycast 八大竞品横向调研与能力对照矩阵。何时更新：竞品对标基准或市场调研结论更新。
- [Lares 核心半成品模块收敛、组件复用解耦与连接器 Mock 规范设计（R2）](./design/lares-r2-core-modules-redesign.md)：`library/` 资产注册表与冲突修复、`PromptComposer`/`ThreadComposer`/`CenteredAgentBar` 三层收敛、`lares.connector.v2` 与 9 态 Mock 矩阵及 Fail-Closed 规范。何时更新：资产注册表、Composer 架构、连接器预设矩阵或 Fail-Closed 规则改变。
- [Lares 与 Herdr 生产级演进总控方案与可追溯性主索引](./design/lares-herdr-architecture-master-plan.md)：R1–R4 结论先行总纲、五文档导航、规范术语与跨文档一致性对账台账、需求/验收追溯矩阵与 `AGENTS.md` 硬不变量合规声明。何时更新：任意 R1–R4 核心决策、术语契约或阶段门禁基线调整。

## 商业发售套件 · Wave P1

- Product Hunt、Show HN、即刻与小红书的中英文文案、30 秒分镜及 200 席发售流程随发布节奏更新。[发售手册](./launch/PRODUCT_HUNT_LAUNCH.md)
- 自托管边界、计费模型、零 Token 巡检和入口体积的比较随同口径实测更新。[竞品对比与测量口径](./launch/BENCHMARK_COMPARISON.md)
- 五档价格、Polar 产品映射、Webhook 配置和 Ed25519 离线签发步骤随契约或部署配置更新。[定价与授权运维](./launch/PRICING_AND_PACKAGING.md)

## 开发、CLI 与运行基础

- [开发工作流](./development-workflow.md)：新 agent 上手入口，分支与 worktree、提交格式、门禁、PR、独立验收、已知坑和逃生口。何时更新：分支策略、门禁、PR 脚本或已知坑改变。
- [开发说明](./development.md)：本地开发、API 验证和运行方式。何时更新：命令、端口、环境变量或本地运行流程改变。
- 蜂群 CLI、MCP 资源发现或执行参数改变时更新 [CLI 与 MCP 操作指南](./cli-mcp-guide.md)。
- 从一篇多链接帖子筛选机会、设置哨兵和孵化业务，参见[工作台使用指南](./USER_GUIDE_UPGRADE.md#从多链调研到数字业务)和[CLI/MCP 命令对照](./cli-mcp-guide.md#7-原生调研哨兵与业务孵化)。四套新增商业 Pack 随本次集成提供。
- Gemini Decision 1 可批量评估多模态输入，视频裁片另需开启 `vertical_media`。Google BYOK 配置、三区拍板与导出见[视频裁片使用指南](./USER_GUIDE_UPGRADE.md#gemini-decision-1-多模态决策与视频智能裁片)，自动化调用见[CLI/MCP 示例](./cli-mcp-guide.md#6-gemini-decision-1-与视频裁片)。当前契约已冻结，运行时集成进度见[GD1 交付清单](../openspec/changes/lares-gemini-decision-video-edit-v1/tasks.md)。
- Web vNext 的能力台、四种商业模板、Packs、三步引导及蜂群协作入口变更时更新[商业化与蜂群协同使用指南](./USER_GUIDE_UPGRADE.md)。
- [桌面端打包与 390px 移动端验收手册](./DESKTOP_MOBILE_OPERATIONS.md)：桌面宿主与 `lares-node` 打包产物、本地 Hub 自愈 / 诊断流程、`390×844` 移动端验收清单。何时更新：打包命令、桌面宿主诊断流程或移动端验收标准改变。
- [Lares 手机伴侣架构与操作手册](./MOBILE_COMPANION.md)：PWA 2.0 安装与系统分享接入、E2EE 扫码配对（局域网直连 ↔ 公网中继）、`since_seq` 断网续传、离线发件箱与 Capacitor iOS/Android 零重写打包步骤。何时更新：手机长连协议、PWA 缓存/推送策略、离线发件箱或 Capacitor 原生桥接与打包步骤改变。
- [Fleet README](./fleet/README.md)：Fleet 能力入口和模块定位。何时更新：Fleet 文档入口或模块边界改变。
- [Fleet 合同](./fleet/contract.md)：`lares.fleet.v1` 与 `lares.node.v1`。何时更新：节点、隧道、协议字段或安全边界改变。
- [真实 Herdr PTY 透传验证](./design/herdr-raw-passthrough-2026-11-25.md)：Herdr 0.9.5 socket、lares-node executor 回落和 raw/resize 能力边界。何时更新：Herdr 协议或真实端到端证据改变。
- [客户端开发说明](./client/development.md)：Web/Mobile 客户端脚本和验证方式。何时更新：客户端工作区、脚本或验证命令改变。

## 客户端规格与设计

- [客户端文档索引](./client/README.md)：客户端规格、交接和 OpenSpec 入口。何时更新：客户端目录、合同或 change 列表改变。
- [后端联调切片](./client/integration/backend-integration-slices.md)：真实控制面对接切片和 owner 定位。何时更新：接入状态、切片排序或联调边界改变。
- [统计、工具与连接器后端交接](./client/integration/tooling-stats-backend-handoff.md)：统计、Skills、MCP、Bot 工具和连接器接入。何时更新：能力声明、接入状态或权限边界改变。
- [用量路由后端交接](./client/integration/usage-routing-backend-handoff.md)：用量账本和 Provider 路由。何时更新：账本字段、路由规则或 Provider 状态改变。
- 目录树、双槽画布、核心路由或预览边界改变时更新 [Web vNext 工作台 UI 规格](./client/design/web-workbench-ui-spec.md)。
- [客户端设计系统](./client/design-system.md)：共享样式令牌和门禁。何时更新：设计令牌、样式边界或检查脚本改变。
- [Iframe 沙箱审计](./client/design/iframe-sandbox-audit.md)：预览隔离、Cookie 和敏感路径审计。何时更新：预览转发、Origin 或敏感路径策略改变。
- [主操作审计](./client/design/primary-actions-audit.md)：列表和卡片主按钮审计。何时更新：交互入口或主操作门禁改变。
- [社交 WorkOS v2 UI 规格](./client/design/social-workos-v2-ui-spec.md)：社交化界面规格。何时更新：该 change 的界面合同改变。
- [任务管理 v2 UI 规格](./client/design/task-management-v2-ui-spec.md)：任务清单和视图规格。何时更新：任务管理交互改变。
- [任务管理 v2 后端提案](./client/design/task-management-v2-backend-proposal.md)：历史后端交接提案。何时更新：提案状态或归档关系改变。
- [UI 美化路线](./client/design/ui-polish-roadmap.md)：走查结果和后续批次。何时更新：新的走查或优先级改变。
- [agentes-chat 借鉴记录](./client/agentes-chat-reference.md)：外部参考、许可和取舍。何时更新：参考来源或许可边界改变。

## 交接与部署

- [后端 Agent 审计提示词](./handoffs/backend-agents-audit-v1.prompt.md)：后端对接入口和合同引用。何时更新：审计合同、提示词或 owner 边界改变。
- [前端 V3 联调交接](./handoffs/v3-frontend-integration-handoff.md)：V3 跨端联调验收。何时更新：联调证据或交付状态改变。
- [前端 Bots v4 合同](./handoffs/frontend-bots-v4-contract.md)：多模态、动态 Pane 和商业化底座合同。何时更新：v4 后端合同改变。
- [Phase 2 resident inbox 合同](./handoffs/frontend-phase2-resident-inbox-contract.md)：Bot、收件箱和生命周期。何时更新：Phase 2 路由或错误合同改变。
- [Phase 3 panes/stats 合同](./handoffs/frontend-phase3-panes-stats-contract.md)：Agent panes、workspace 和 stats。何时更新：Phase 3 API 字段改变。
- [Plugins、Skills 与 connectors 合同](./handoffs/frontend-plugins-skills-connectors-contract.md)：插件资产和连接器。何时更新：能力 flags 或 action 改变。
- [Queue / concurrency 合同](./handoffs/frontend-queue-concurrency-contract.md)：队列、幂等和并发规则。何时更新：排队、并发或预算字段改变。
- [生产鉴权开通](./deploy/AUTH.md)：session 模式鉴权和设备流程。何时更新：鉴权配置、设备或恢复流程改变。
- [Docker Compose 部署 Runbook](./deploy/RUNBOOK.md)：生产变量、Compose 和部署操作。何时更新：部署命令、变量或服务拓扑改变。
- 镜像、网关、压测口径、Web 入口体积及快照/SSE 同步行为改变时更新[部署与性能基线](./DEPLOY_AND_PERF.md)。
- 发布流程、19-spec E2E/Axe 矩阵或 UI 债棘轮改变时更新 [CI/CD 与发布运维手册](./operations/cicd-and-release.md)。矩阵中 `preview-origin-isolation.spec.ts` 验证沙箱，`bot-deck-stress.spec.ts` 压测 30 个以上 Bot，`contrast-axe.spec.ts` 检查 10 条路由 × 浅色/深色的对比度。

## 质量、规格与证据

- 原生调研、变更监控与业务孵化的字段、审批或验收状态变化时，同步[摄取规格](../openspec/specs/native-research-ingestion/spec.md)、[哨兵规格](../openspec/specs/zero-llm-watchdogs/spec.md)、[矩阵与孵化规格](../openspec/specs/opportunity-matrix-and-venture-launch/spec.md)和[交付清单](../openspec/changes/lares-native-research-watch-venture-v1/tasks.md)。

- [目标波次交付证据审计](./design/goal-wave-evidence.md)：P1–P3、T6–T8、T1–T2 的源码、测试、提交和缺口核查。何时更新：波次实现或独立验收证据改变。
- [页面功能 UI 审计 v2](./design/ui-audit-v2.md)：逐页核对主任务、四态、主操作、可访问性、证据和最小复跑命令。何时更新：页面功能、状态边界或专门验收证据改变。
- [全量 E2E 分诊记录](./quality-e2e-gaps.md)：全量 Playwright 失败分类、阻塞项和复跑命令。何时更新：E2E 失败清单、基线或 verify 矩阵改变。
- [OpenSpec 剩余任务清账审计](./quality-spec-audit.md)：指定 change 的任务状态、证据和 live/生产缺口。何时更新：任务状态或验收证据改变。
- [Wave 2 前端只读自查](./wave2-selfreview.md)：主动 Agent Wave 2 的安全、降级和入口审计。何时更新：Wave 2 修复或复审完成。
- [Agent Team UX OpenSpec](../openspec/changes/lares-agent-team-ux-v1/proposal.md)：W0–W6 规格和任务。何时更新：规格、任务或验收命令改变。
- [Proactive Agent OpenSpec](../openspec/changes/lares-proactive-agent-v1/proposal.md)：意图、风险、检查点、触发器和结果证明合同。何时更新：主动 Agent 合同、门禁或恢复语义改变。
- [Hiring, Org Governance & BYOA OpenSpec](../openspec/changes/lares-hiring-org-v1/proposal.md)：岗位招聘与面试试跑、静态汇报线与 Org Chart、Chief of Staff 目标拆解和 BYOA 外部员工适配器合同。何时更新：招聘生命周期、汇报线规则、总管拆解或外部适配器协议改变。
- [Personal Asset Hub & Steward Patrol OpenSpec](../openspec/changes/lares-asset-hub-v1/proposal.md)：五大只读个人资产总账、敏感路径阻断、Steward 定时巡检与 Hard-Stop 整理提案、桌面 3 分钟首次启动引导合同。何时更新：资产域模型、巡检告警规则、整理提案审批或桌面引导流程改变。
- [Product Closure, Fixed Notice Bar & Runtime Activation OpenSpec](../openspec/changes/lares-product-closure-v1/proposal.md)：顶部 36px 固定通知栏、本机外部运行时全自动发现即启用、输入栏直切运行时与模型档位、动态时段真实每日简报与全站七大页面闭环合同。何时更新：通知栏行为、运行时自动启用、简报或跨页闭环规则改变。
- 集成测试证据位于本地生成的 {ticks}temp/integration-test-runs/{ticks}。运行 {ticks}bun run verify{ticks} 后可查看脱敏日志与 {ticks}summary.json{ticks}。

## 维护入口

- 文档索引双向校验：`node scripts/check-docs.mjs`。何时更新：新增、删除、迁移或重命名 Markdown 后。
- 统一验证入口：`bun run verify`。何时更新：verify gate、证据包或发布门禁改变。
- 文档只描述已存在的实现；无法由代码或测试确认的内容必须标为待确认，不把计划、mock 或静态稿写成已完成。
