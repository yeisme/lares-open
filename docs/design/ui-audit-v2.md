status: draft
owner: agent/lares
updated: 2026-11-23
openspec: —

# Lares 页面功能 UI 审计 v2

## 审计边界与判定

本轮只读检查了 `AGENTS.md`、`docs/client/design/ui-polish-roadmap.md`、`docs/design/goal-wave-evidence.md`、`docs/quality-e2e-gaps.md`、当前路由、页面源码和已有单测/E2E 文件。没有运行重测试、构建、Playwright、真实 Provider 或写操作，也没有修改生产代码。

- **已验证** 表示仓内已有专门测试或本轮已有可引用的真实运行证据。
- **仅已实现** 表示源码明确提供入口或状态，但本轮没有新运行证据。
- **仍缺** 表示没有找到稳定入口、状态分支或对应证据。
- **四态** 依次检查加载、空、错误/离线、权限/锁屏。没有源码或测试证据的状态标为“未见专门覆盖”。
- 主按钮审计按“首屏是否有一个清晰主动作”记录。页面允许上下文内存在次级动作，但不把多个同级按钮误写成唯一主按钮。

## 总览矩阵

| 页面 | 路由/源码 | 首屏主任务与结论 | 四态外层可见性 | 主按钮唯一性 | 可访问性与证据 | 优先级问题 | 最小复跑命令 |
|---|---|---|---|---|---|---|---|
| 今日 | `/today` → `/dispatch`，`apps/web/src/App.tsx:93` | 今日入口实际是调度台。首屏聚焦“等你处理/运行中/待派发”。结论：入口可用，摘要语义由 Dispatch 承担。 | 加载由 Workbench shell 处理；空收件箱、空运行、空待派发均有 `EmptyState`；错误/离线走外层阻断；锁屏沿用 shell。 | 调度台同时有开工、停止、审批等上下文动作，不能称全页唯一。当前行主动作由 `InboxRow`/队列菜单决定。 | `dispatch.spec.ts` 覆盖筛选、审批、对账、停止、键盘、390px、axe；现有证据见 `docs/quality-e2e-gaps.md`。 | P1：`/today` 只是别名，首屏没有独立“今日简报”语义。P2：首屏动作数量随区块变化。 | `cd apps/web && bunx playwright test tests/e2e/dispatch.spec.ts --reporter=line` |
| Bots | `/bots`，`apps/web/src/pages/bots/BotsPage.tsx` | 管理会话、进入 Bot/Team、发送消息。首屏列表与会话双栏，空时提供模板/新建入口。 | `bots-workspace-loading`、`EmptyState`、历史阻断、锁屏与连接错误分支均在源码；离线旧控制面用 `bots-history-blocker`。 | 列表有搜索、模板、新建，线程还有编辑/画布/电脑/检查器等多入口，主按钮不唯一但按区域分层。 | `bots.spec.ts` 覆盖四视口、axe、发送、群聊、旧控制面；`bots-routing.spec.ts` 仍有全量失败待复核。 | P1：会话区动作密集，首次进入的下一步不够单一。P2：P2 keyboard 仍有 Enter 聚焦证据缺口。 | `cd apps/web && bunx playwright test tests/e2e/bots.spec.ts tests/e2e/bots-routing.spec.ts --reporter=line` |
| Agents | `/agents`，`apps/web/src/pages/agents/AgentsPage.tsx:80-190` | 查看 Agent 泳道、队列和未分配任务，首屏是 PageBar + 筛选 + 泳道。 | loading Skeleton、无数据/筛选空 `EmptyState`、error `EmptyBlocker`、derived 只读 banner 均有；锁屏由 Workbench 传入 lane。 | 全局并行上限、QuickAssign、拖放派发是不同作用域，未形成单一主按钮。 | `agents-board.spec.ts` 覆盖队列能力、推导只读、筛选、Run 抽屉和 axe；E2E 证据部分受全量就绪问题影响。 | P1：首屏同时强调调度、筛选、QuickAssign、拖放。P2：推导视图的“可看/不可写”需要更明显的操作分组。 | `cd apps/web && bun run test:unit -- tests/unit/agents-team-board.test.tsx tests/unit/agents-lane-workcard.test.tsx` |
| Dispatch | `/dispatch`，`apps/web/src/pages/dispatch/DispatchPage.tsx` | 处理审批、对账、运行和待派发队列。首屏简报、分段筛选、收件箱和运行区可见。 | 空收件箱/运行/Bot/待派发均有 `EmptyState`；events_lost 恢复条已有实现；错误/离线由 Workbench fail-closed。 | 每个队列行有主动作，页面整体没有单一主按钮，这是设计上的 triage 工作流。 | `dispatch.spec.ts` D1–D10；`recovery-banner.test.ts` 已覆盖恢复横幅；路线图确认 J/K/A/R/O 设计。 | P1：复杂度来自多个区块同时可操作。P2：全量日志中的旧 `inbox-open`/路由失败需单独复跑，不应直接归因页面回归。 | `cd apps/web && bunx playwright test tests/e2e/dispatch.spec.ts --reporter=line` |
| Quests | `/quests`，`apps/web/src/pages/quests/QuestsPage.tsx` | 在“等你决定/目标/提醒/任务线/品味中心”之间切换。首屏 PageBar 显示待处理、待办、目标完成数。 | 初始同步 Skeleton；各 Tab 的空态由子组件提供；能力关闭时隐藏 missions/taste；错误/离线依赖 Workbench 状态。 | 密度切换是唯一 PageBar action，具体 tab 内再有审批/目标动作，分层清楚。 | `tasks-views.spec.ts` 覆盖旧 `/quests?tab=todos` 重定向到 `/tasks`；Quests 专属 E2E 未见。 | P1：任务已迁移，`/quests` 仍承担多个工作语义。P2：能力关闭与空态需要在每个子 Tab 单独验。 | `cd apps/web && bun run test:unit -- tests/unit/tasks-v2-agent-stats.test.ts` |
| Workbench | `/workbench` 深链，`apps/web/src/pages/workbench` | 实验工作台的树、折叠、追踪和阶段面板。源码注明不挂导航。 | Workbench shell/页面测试有 loading、折叠和树状态；旧控制面阻断由统一 shell 提供；权限状态依赖 Workbench。 | 页面内主动作随 stage 改变，没有固定全局主按钮。 | `workbench-shell.spec.ts`、`workbench-tree.spec.ts`、`workbench-fold.spec.ts`、`workbench-telemetry.spec.ts`、`workbench-keys.spec.ts`；路线图明确 Workbench 是独立场景。 | P1：深链入口对新用户不可发现。P2：需补页面级四态和权限说明的独立证据。 | `cd apps/web && bunx playwright test tests/e2e/workbench-shell.spec.ts tests/e2e/workbench-tree.spec.ts tests/e2e/workbench-fold.spec.ts --reporter=line` |
| Cockpit | `/cockpit/:thread?`，`apps/web/src/pages/cockpit/CockpitPage.tsx:146-220` | 观察一个线程的空间、成果、因果链、审批和时间轴。无 thread 会选默认线程并改写 URL。 | 无快照/无线程均有 `EmptyBlocker`；guest 只读隐藏写操作；stale/health badge 可见；离线连接态有阻断。 | 舞台模式、自治推杆、静音、接管、恢复等动作并列，按舞台语境分组，不能称唯一主按钮。 | `cockpit.spec.ts` C1–C12 覆盖深链、时间轴、审批、访客、动效和 fail-closed；源码有 `aria-label` 舞台/观察者/时间轴。 | P1：首屏同时承担观察、审批、接管和回滚。P2：guest/locked 与 stale 的组合状态需要专门 axe 证据。 | `cd apps/web && bunx playwright test tests/e2e/cockpit.spec.ts --reporter=line` |
| Fleet | `/fleet`，`apps/web/src/pages/fleet/FleetPage.tsx:89-100` | 查看机群遥测、线程、机器抽屉、派发和工作区。 | 无 overview 显示 Skeleton 或 `fleet-unavailable`，并提供 retry；抽屉有关闭/返回；写按钮在无 overview 时禁用。 | “派发线程”是明确 primary，“添加机器”为次级；列表/抽屉内动作仍按对象分组。 | `fleet.spec.ts` F1–F12 覆盖遥测、筛选、机器、终端、添加、工作区、390/1440 axe、减少动效。 | P1：机群不可用时首屏可操作性只剩重试，需确认重试后的错误文案一致。P2：线程抽屉动作较多。 | `cd apps/web && bunx playwright test tests/e2e/fleet.spec.ts --reporter=line` |
| Commerce | `/commerce`，`apps/web/src/pages/commerce/CommercePage.tsx` | 查看套餐、余额、剧组报价和 packs 状态。首屏是读取状态，不是消费提交。 | loading `role=status`、entitlement/quote 缺失 `role=alert`、刷新按钮；锁屏/离线不在页面自身处理，依赖外层。 | 只有刷新按钮，消费动作在其他页面的 quote dialog；页面本身没有升级/充值主动作。 | `commerce-v4.test.tsx` 已覆盖余额 null/zero、quote 门禁；T7 新增 packs verify、entitlement 刷新和 fail-closed 证据在提交 `8319b10/26f1786`。 | P1：页面显示“packs 已验证”但没有管理或修复入口，失败后只能阻断。P2：live `/v1/commerce/packs/verify` 服务端缺口需保留真实拒绝原因。 | `cd apps/web && bun run test:unit -- tests/unit/commerce-v4.test.tsx` |
| Media | `/media`，`apps/web/src/pages/media/MediaJobsPage.tsx:166-210` | 提交媒体任务、查看候选、采纳和未知结果对账。首屏表单 + 任务列表/详情双栏。 | loading Skeleton、空任务 `EmptyState`、错误 `role=alert`、未知结果 reconcile、锁屏 prompt 遮蔽均有；权限通过 capability/locked 控制。 | “提交任务”是表单主按钮，刷新为次级；详情里的采纳/对账按状态出现。 | `media-jobs.test.tsx` 和 `media.spec.ts` 覆盖 compare_3/adopt/unknown、锁屏和媒体查看器；server `media-v4.test.ts` 有 2 个通过用例的既有证据。 | P1：表单和详情同时可写，首屏注意力分散。P2：quote dialog 与任务提交的错误链需保持同一状态文案。 | `cd apps/web && bun run test:unit -- tests/unit/media-jobs.test.tsx && cd ../.. && bun test server/tests/media-v4.test.ts` |
| System | `/system`，`apps/web/src/pages/system/SystemPage.tsx:106-240` | 管理安全、设备、连接器、工具、插件和偏好，目录跳转到长页面分区。 | ready 前 Skeleton；能力位关闭时用 `CapabilityDisabled`；安全区有 kill switch 和 egress；错误分支在各 panel；锁屏传给安全/写入组件。 | PageBar action 是打开统计；各分区拥有独立写动作，页面整体无唯一主按钮。 | `office-workbench.spec.ts` 覆盖旧控制面阻断、插件分区、锁屏记忆；`system` 专项 E2E 未见。 | P1：长页面多个高影响写操作共存，主任务不够聚焦。P2：每个能力关闭/离线 panel 需逐区验证。 | `cd apps/web && bun run test:unit -- tests/unit/office-workbench.test.tsx` |
| Guide | `/guide`，`apps/web/src/pages/guide/GuidePage.tsx:15-30` | 公开说明页，介绍页面和演示截图/成本。首屏是阅读，不触发控制面。 | 无异步加载/网络错误分支；图片由浏览器 lazy load；不存在权限写操作。 | 没有主按钮，符合说明页目标；当前只提供内容阅读。 | `GuidePage` 有 PageBar、标题和图片 alt；路线图记为仅已实现，未见专门 guide E2E/截图证据。 | P2：缺图片加载失败/内容不可用外层反馈；缺专门无障碍运行证据。 | `cd apps/web && bunx playwright test tests/e2e/guide.spec.ts --reporter=line` |
| Plugin | `/p`、`/p/:pluginId/:pageId?`，`apps/web/src/pages/plugin-pages/PageHost.tsx` 与 `system/PagePluginsPanel.tsx` | 浏览插件页、隐藏/显示、启停和不可逆卸载。 | PageHost loading Skeleton、disabled/missing EmptyState、declarative 空块、sandbox locked 均可见；管理页 loading/empty 也有；mock/离线卸载 fail-closed。 | 管理页每行有开关、隐藏、卸载，卸载需二次确认；页面索引每行隐藏/显示，整体无唯一主按钮。 | `page-plugin-management.spec.ts`、`page-plugin-sandbox.spec.ts`、`page-plugin-apparatus.spec.ts`；全量日志曾出现卸载按钮 30s 超时，需独立复跑，不能写成稳定回归。 | P1：卸载是不可逆高影响动作，当前与启停/隐藏同列；应保持二次确认和错误保留行。P2：插件页缺统一 page-level PageBar。 | `cd apps/web && bunx playwright test tests/e2e/page-plugin-management.spec.ts tests/e2e/page-plugin-sandbox.spec.ts --reporter=line` |

## 跨页面问题优先级

| 优先级 | 问题簇 | 证据边界 | 最小下一步 | 不相交写域 |
|---|---|---|---|---|
| P1 | 高影响页面缺单一首屏意图 | Agents、Cockpit、System、Plugin 同时呈现多个可写区；源码证据明确，尚无统一 UI 门禁。 | 逐页定义一个首屏 primary，保留次级动作在局部区域，补 1440/390 light/dark axe。 | 对应页面目录和专属测试，禁止改共享路由。 |
| P1 | 离线/能力关闭状态不均匀 | Agents、Fleet、System、PageHost 有明确阻断；Guide 没有异步失败态；Commerce 依赖外层。 | 为每页建立状态矩阵测试，先覆盖现有 `data-testid`，不添加 mock fallback。 | `apps/web/tests/unit/**` 或对应 page E2E。 |
| P1 | 插件卸载与 Commerce 高影响写操作 | 插件卸载已有二次确认和 fail-closed；T7 packs live 服务端路径仍可能拒绝。 | 独立复跑卸载两条与 T7 commerce focused suite，记录真实响应。 | 插件管理页或 commerce 页面，不共享修改。 |
| P2 | 页面级标题/导航骨架不一致 | 路线图确认 PageBar 已覆盖主要管理页，但 Quests/System/Plugin/Guide 的骨架仍不同。 | 先做只读 PageBar 对照表，再单独派 UI writer。 | 各页面目录，避免改 `ui-kit`。 |
| P2 | 键盘与焦点跨页面不一致 | Dispatch 键盘证据成熟；Bots session Enter 聚焦仍有缺口；Workbench 有专门键盘 E2E。 | 单独复跑 `session-keyboard-p2`，只修真实失败点。 | `apps/web/src/pages/bots/SessionSidebar.tsx` 与该测试。 |

## 证据与复跑原则

- 本轮没有把源码存在、历史日志、单页单跑或 mock 结果混写成全量验证。
- 全部 Playwright 命令从 `apps/web` 执行。
- 需要视觉尺寸、真实浏览器 axe 或响应式结论时，必须重新构建并运行对应 E2E；本审计没有生成截图。
- T7 当前可引用的 focused 证据为 `commerce-v4.test.tsx` 7 passed，服务端 `server/tests/media-v4.test.ts` 2 passed；这是已有任务复跑结果，不代表全量 verify。
- 并行 dirty WIP 保持不动，未修改任何生产代码。
