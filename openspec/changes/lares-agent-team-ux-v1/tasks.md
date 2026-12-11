# 任务：Lares Agent Team UX v1

> 本 change 当前只冻结规格与设计（2026-11-19，本轮不改 `apps/web` / `packages` 生产代码）。下列任务是下一波实现的拆分单元，每条自带验收命令；命令在 `apps/web` 下执行，除非另行注明。设计稿：`~/herdr-survey/lares-design/`。

## W0 规格与设计（本轮）

- [x] 0.1 冻结 proposal / design / 五个 capability spec。验收：`~/.bun/bin/openspec validate lares-agent-team-ux-v1 --strict --no-interactive`。
- [x] 0.2 设计文档 `docs/design/agent-team-ux.md`（IA、编排模型、状态语义、herdr 原生与 TUI 边界、浮层、密度与节奏）。验收：`test -s docs/design/agent-team-ux.md`。
- [x] 0.3 静态设计稿 6 页 + 截图 24 张（5 场景 + 导航 × 深浅 × 1440/390）。验收：`ls ~/herdr-survey/lares-design/shots/*.png | wc -l` ≥ 12。
- [x] 0.4 吸收 `~/herdr-survey/agent-team-design-research.md`（文件落地后逐条标注采纳 / 不采纳 + 理由，写入设计文档「研究吸收」一节）。验收：`grep -c '采纳' docs/design/agent-team-ux.md` ≥ 研究条目数。

## W1 终端流稳定（terminal-stream-stability）

- [x] 1.1 终端连接只依赖 transport、threadRef 和能力状态，最新回调通过 ref 读取。证据：`bun run --cwd apps/web test:unit tests/unit/terminal-stream-stability.test.tsx`，父组件重渲染十次只有一次连接，切换线程关闭旧连接。
- [x] 1.2 1/2/4/8/15 秒退避、±20% 抖动与五次上限，终端致命码显示恢复指引。证据：同一单测文件验证重复断线事件、恢复、手动重连与致命码。
- [x] 1.3 seq 单调、ANSI 行级 diff、rAF 合帧。证据：同一单测文件验证旧帧和重复帧被丢弃，且只有变动行产生 DOM 更新；`bun run --cwd apps/web test:e2e tests/e2e/terminal-perf.spec.ts` 使用 10k 行和 30 FPS 目标，当前前端渲染测试长任务时间占比 1.28%，回显 p95 为 61ms。
- [x] 1.4 仅在行级 diff 的长任务时间超阈值时启用备用渲染方案。（✅ 2026-11-28 Wave B/C 实测证据：impl `apps/web/src/lib/perf/render-budget.ts`、`DiffViewport.tsx`、`GitDiffPane.tsx`、`ApprovalDiff.tsx`；4× CPU 节流校准实测 1k/2k 行保持 `full` 不切换、5k/10k 行超阈值自动切换 `windowed` 备用渲染（46 DOM 节点 / 3ms）；test `apps/web/tests/e2e/diff-fallback.spec.ts` 与 `terminal-perf.spec.ts -g 'fallback|长任务|10k'` 全部通过。）

## W2 herdr 原生会话视图（herdr-native-session-view）

- [x] 2.1 成员详情新增「herdr 会话」tab（默认打开）：pane → agent → turn → label；缺字段显示「未接入」，null 不渲染 0。证据：apps/web/src/pages/fleet/HerdrNativeSession.tsx:148-155,175-190；apps/web/tests/unit/herdr-native-session.test.tsx:94-131。
- [x] 2.2 回合未接入 / 投影未声明 / 无 PTY 三条降级路径。证据：apps/web/src/pages/fleet/HerdrNativeSession.tsx:140-173,280-318；apps/web/tests/unit/herdr-native-session.test.tsx:94-124。
- [x] 2.3 TUI 改为抽屉逃生口，关抽屉即断开。证据：apps/web/src/pages/office/HerdrPaneFlipView.tsx；apps/web/tests/unit/herdr-native-session.test.tsx:134-147。
- [x] 2.4a （原 2.4）提问卡就地回答、events_lost 只给对账。证据：`apps/web/src/pages/office/AgentQuestionCard.tsx:19-107`、`apps/web/tests/e2e/office-workbench.spec.ts:123-130`、`apps/web/tests/unit/herdr-native-session.test.tsx:70-91`。
- [x] 2.4b （原 2.4 剩余）原生会话内接管二次确认。（✅ 2026-11-28 Wave B/C 实测证据：impl `apps/web/src/pages/fleet/HerdrNativeSession.tsx`、`herdr-takeover.ts`、`TakeoverConfirm.tsx`、`apps/web/src/pages/office/HerdrPaneFlipView.tsx`；点击接管先展示范围/控制者/恢复说明二次确认，取消零写入、确认后调用既有控制面命令；test `herdr-takeover.test.tsx`、`apps/web/tests/e2e/herdr-takeover.spec.ts`、`apps/web/tests/e2e/office-workbench.spec.ts` 全部通过。）

## W3 编队编排看板（agent-team-orchestration）

- [x] 3.1 看板骨架：角色泳道、泳道头 active/max、编队头容量条（并发 / 预算）。证据：apps/web/src/pages/agents/team-board-model.ts（laneCapacity / teamCapacity，上限不可得写「—」不写 0）、apps/web/src/pages/agents/AgentsPage.tsx 泳道头 agents-role-capacity-*、apps/web/src/pages/agents/TeamBoard.tsx 编队头容量条 + 满载 / 预算徽章；apps/web/tests/unit/agents-team-board.test.tsx。
- [x] 3.2 依赖与交接展示。证据：apps/web/src/pages/agents/TeamBoard.tsx 依赖边「A 等 B」与交接链「从 X 交给 Y · 状态 · 时间」，[] 写「无依赖 / 无交接」、字段缺失或 null 写「未接入」；环与指向不存在成员标「依赖异常」不丢；LaneCard 成员卡能力标签、等上游 / 阻塞下游；apps/web/tests/unit/agents-team-board.test.tsx。mock 数据尚未带这些字段，演示态全部显示「未接入」。
- [x] 3.3 审批闸：超过 approval_tier_ceiling 进队列，批准 / 拒绝带反馈走既有审批命令。证据：apps/web/src/pages/agents/LaneCard.tsx:67-78,137-143；apps/web/tests/unit/agents-lane-linkage.test.tsx:100-151。
- [x] 3.4 控制面补契约字段（成员能力标签、成员级并发、依赖边、交接记录）。证据：`server/src/teams/service.ts:83-109`、`packages/contracts/src/index.ts:1596-1638`、`server/tests/team-contracts.test.ts:7-48`，提交 `b25c085`。

## W4 悬浮球与浮层（floating-dock）

- [x] 4.1 AgentBubblePref 扩展 `{x, y, edge}`，旧 corner 兼容读取。证据：`packages/client-core/src/index.ts:794-803,1002-1017`、`apps/web/tests/unit/agent-bubble-prefs.test.ts`，提交 `fc710e5`。
- [x] 4.2 Pointer 拖拽（> 4px 才算拖）、吸附最近边、避开顶栏 / 底部导航 / 页面输入框、视口缩放夹回。证据：`apps/web/src/app-shell/AgentBubble.tsx:189-249`、`apps/web/src/app-shell/agent-bubble-position.ts:1-95`、`apps/web/tests/e2e/agent-bubble-drag.spec.ts`，提交 `bee2f7c`、`098ec81`。
- [x] 4.3 方向键移动、⌘⇧J 召回并聚焦、读屏文案。证据：`apps/web/src/app-shell/AgentBubble.tsx:154-210`、`apps/web/tests/e2e/agent-bubble-drag.spec.ts` 的方向键/召回断言，提交 `bee2f7c`、`098ec81`。
- [x] 4.4 浮层层级与 enter-only 动效审计。证据：`apps/web/tests/e2e/agent-bubble-drag.spec.ts` 的“只有进场动效”“减少动效”“z-40”断言，`apps/web/tests/e2e/motion.spec.ts` V1/V5/V6，提交 `098ec81`。

## W5 状态语义统一（agent-state-semantics）

- [x] 5.1 抽出共享 agentStateCopy(state) 与 AgentStateBadge 统一八态文案与色；未知值归为状态不明 · 等待对账。证据：packages/ui-kit/src/monitor.tsx AGENT_STATE_COPY / agentStateCopy / toMonitorState，STATE_META 与 AGENT_MARK 文案同源；旧手写文案已替换（TodoSideView、BotChat、BotComputer、RunReplayPage、dispatch-model STATE_STRIP、lanes-logic STATE_LABEL、LaneCard），client-core AGENT_STATE_LABEL_ZH.unknown 对齐；apps/web/tests/unit/agents-team-board.test.tsx、apps/web/tests/unit/agent-status.test.tsx。
- [x] 5.2 stale / lost / unknown 只给对账；failed 才给重试（新建 Run）。证据：apps/web/src/pages/agents/agents-workcard-model.ts:20-38、apps/web/src/pages/agents/LaneCard.tsx:119-143、apps/web/src/components/LiveWorkCard.tsx:113-126；apps/web/tests/unit/agents-lane-workcard.test.tsx:100-151。
- [x] 5.3 顶栏要你处理计数不可得时显示 —。证据：apps/web/src/app-shell/HudStatusBar.tsx needsYouCount（无快照 → null → 「—」，data-unknown，不触发清零庆祝）；apps/web/tests/unit/agents-team-board.test.tsx。
- [ ] 5.4 全量回归。验收：`bun run --cwd apps/web test:e2e`；完成判据：全量 Playwright 输出 `0 failed`，所有 skipped 有任务编号和原因记录，且 `docs/quality-e2e-gaps.md` 中无未解释失败。历史基线为 550 passed、7 failed、13 skipped。2026-11-28 Wave C/D 已跑通 19 个核心与新增 spec 及 2 个真后端 spec，但尚未跑满全量 104 个 spec，诚实保留未勾。

## W6 单一真源与 Workbench 转正

- [x] 6.1 令牌化：落实 #0A84FF 强调色与 Agent 身份色边界，并让令牌来源可追溯。证据：`docs/adr/0002-accent-color.md:8-24`、`apps/web/src/styles/tailwind.css:72-74,161-163`、`packages/tokens/src/colors.ts:63-65,150-152`、`packages/tokens/tests/tokens.test.ts:5-20`，提交 `6a4fc76`、`4e32ec8`。专项验收命令：`node apps/web/scripts/check-ui-selectors.mjs && bun test packages/tokens`。
- [x] 6.2 Workbench 转正：仅 `/workbench` 作为内置页并挂在工作组首位，不改 SCENES。证据：`apps/web/src/App.tsx:33,76`、`apps/web/src/app-shell/scenes.ts:33-48,81-94`、`apps/web/tests/unit/scenes-navigation.test.ts:5-15`，提交 `6add8d1`、`3ca6e05`。
- [x] 6.3 三镜头：编队、成员、回合镜头共享选择上下文。证据：`apps/web/src/pages/workbench/stage/Lenses.tsx:5-30`、`apps/web/src/pages/workbench/stage/Stage.tsx:224-260`、`apps/web/tests/unit/workbench-shell.test.tsx:128-147`、`apps/web/tests/unit/workbench-atelier.test.tsx:114-131`，提交 `1c81c72`、`45a219d`。
- [x] 6.4 遥测：事件到物理量、hover 溯源与 null 不渲染成 0。证据：`apps/web/src/pages/workbench/workbench-model.ts:320-485`、`apps/web/src/pages/workbench/stage/TraceLayer.tsx:46-59,153-178,267-297`、`apps/web/tests/unit/workbench-trace.test.ts:32-60`、`apps/web/tests/e2e/workbench-telemetry.spec.ts:16-123`，提交 `2e929c8`、`22f6921`。

## 21 项核对汇总

| 项目 | 判定 | 证据或缺口 |
| --- | --- | --- |
| 1.4 | 未开始 | 当前只有行级 diff、虚拟化和性能测量，未有阈值切换实现 |
| 2.1 | 已实现 | HerdrNativeSession 字段/回合渲染与单测 |
| 2.2 | 已实现 | unknown/disconnected/events_lost/无终端降级与单测 |
| 2.3 | 已实现 | 原生优先与终端逃生口 |
| 2.4 | 部分 | 提问卡、events_lost 对账已实现，原生接管二次确认缺专项证据 |
| 3.1 | 已实现 | 泳道头 active/max（不可得「—」）与编队头容量条 |
| 3.2 | 已实现 | 依赖边、交接链三态（有值 / 无 / 未接入）与依赖异常 |
| 3.3 | 已实现 | LaneRunApproval 与批准/拒绝/未知对账单测 |
| 3.4 | 未开始 | 需独立服务端字段 change |
| 4.1 | 未开始 | AgentBubblePref 仍是 corner 结构 |
| 4.2 | 未开始 | 无 Pointer 拖拽/吸附实现 |
| 4.3 | 部分 | ⌘J/Esc 已有，方向键与 ⌘⇧J 缺失 |
| 4.4 | 部分 | 通用 Popover/Axe 已有，专项层级审计缺失 |
| 5.1 | 已实现 | agentStateCopy 共享文案，旧手写文案已替换 |
| 5.2 | 已实现 | stale/lost/unknown 对账路径与测试 |
| 5.3 | 已实现 | 计数不可得显示「—」与单测 |
| 5.4 | 待验证 | 历史全量基线为 550/7/13，本轮未运行，不能宣称 0 failed |
| 6.1 | 已实现 | ADR 0002、主色板 token、tokens.test.ts 与提交 6a4fc76/4e32ec8 |
| 6.2 | 已实现 | `/workbench` 路由、Work 组入口、导航单测与提交 6add8d1/3ca6e05 |
| 6.3 | 已实现 | village/distill/loom/rhythm 镜头、共享 focusRef/pinnedRef 与单测 |
| 6.4 | 已实现 | 物理量溯源、事件字段、hover/键盘详情、null 规则与专项单测/e2e |

## 2026-11-23 第二轮对账

6.1–6.4 已由 `docs/design/spec-status-2026-11-23.md` 的源码、测试和提交证据补勾。1.4、2.4b 保持未实现，5.4 保持待验证。

## 2026-11-28 第三轮对账（Wave B/C/D）

1.4（10k 行 diff 长任务超阈值 `windowed` 备用渲染）与 2.4b（原生会话内接管二次确认）已由实测代码、单测与 E2E 证据补勾；5.4（全量 104 spec Playwright 回归）尚未跑满全量，诚实保留未勾。
