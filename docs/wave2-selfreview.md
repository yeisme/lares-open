status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Wave 2 前端只读自查

任务：`T-lares-wave2-selfreview`  
审计范围：Wave 2 前端组件、主动 Store/API/selectors/types、工作台挂载点与新增 E2E。  
审计时间：2026-11-22。  
审计边界：本轮只读代码并写清单，没有修改生产代码，没有运行 `bun run build`、`bun run verify` 或 Playwright。

## 结论摘要

当前实现已经具备契约卡、检查点视图、结果报告、触发器编辑器和若干本地状态操作，但仍有几处会让 Wave 2 的真实验收失败。最高风险集中在数据降级语义、未知检查点的 fail-closed 行为、父层丢失处置参数，以及结果报告和触发器界面实际上没有可达入口。

## P0 问题

### P0-1 未知检查点默认放开全部操作

- 位置：`apps/web/src/features/proactive/components/CheckpointPanel.tsx:49-50`
- 问题：当 `allowedActions` 缺失或为空时，组件把全部七种动作当作允许。未知 `kind` 也会走 `EvidenceFallback`，却继续显示 `approve`、`redirect`、`rollback_step` 等高影响动作。Step 6 的契约要求未知检查点只允许 `defer / reject`。
- 风险：缺字段或新后端 kind 会变成默认放行面，违反安全 fail-closed。
- 修法：缺失、空数组或未知 kind 统一降级为 `['defer', 'reject']`，并把该策略写成共享 selector 或组件常量。只有后端明确返回的动作才可渲染。

### P0-2 工作台父层丢弃检查点处置参数

- 位置：`apps/web/src/pages/workbench/index.tsx:217`
- 问题：`CheckpointPanel` 产出 `resolutionId`、`note`、`scopePatch`，父层只取 `input.action` 调用 `proactiveStore.resolveCheckpoint`。改方向、限范围、预算补丁、备注和组件生成的 resolution id 全部丢失。
- 风险：用户看到的决策和后端实际执行的决策不一致，`redirect` 与 `restrict_scope` 会表现为普通动作，审计证据也不完整。
- 修法：Store/API 接受完整 `ResolveCheckpointInput`，父层原样转发 `resolutionId`、`note` 和 `scopePatch`。

### P0-3 Wave 2 结果报告和触发器没有真实入口

- 位置：`apps/web/src/pages/workbench/index.tsx:198-219`、`apps/web/src/features/proactive/components/FloatingInterventionHud.tsx:26-27`
- 问题：工作台只通过 HUD 打开 `contract` 或 `checkpoint`。HUD 没有 outcome/triggers 入口，`panel === 'outcome'` 与 `panel === 'triggers'` 分支无法由现有 UI 到达。
- 风险：Step 10/11 组件虽存在，但用户无法从真实工作台走到结果报告或触发器配置，完整链路 E2E 会在入口阶段挂掉。
- 修法：在右栏 inspector 加入三个可达 Tab 或明确按钮，分别切换 contract/checkpoint、outcome、triggers，并让站点选中状态决定当前 report/trigger。

## P1 问题

### P1-1 离线刷新会清空最后一次有效快照

- 位置：`apps/web/src/features/proactive/api-client.ts:16-24`、`apps/web/src/features/proactive/store.ts:15`
- 问题：请求失败返回全空的 `offline` 状态，Store 直接替换当前状态。契约要求断线时保留最后一次快照并只读显示。
- 风险：短暂断网会让契约、检查点、报告、触发器全部消失，用户无法重试原 resolution。
- 修法：API 层返回带错误状态的结果，Store 在失败时保留业务集合，只更新 `connection` 和同步时间。

### P1-2 resolution 失败后永久锁死，无法用原 id 重试

- 位置：`apps/web/src/features/proactive/store.ts:16-41`
- 问题：失败后 `pendingResolutionIds` 保留为 `true`，下一次相同操作直接返回，不会再次调用 API。契约要求保留原 id 供重试。
- 风险：一次网络失败后，用户只能刷新页面或重建状态，无法按原 operation identity 安全重试。
- 修法：把 pending 与 failed/retryable 分开，失败保留 resolution id 但允许同 id 再次提交，成功后才清理或标记完成。

### P1-3 三态字段被默认空数组和默认文案吞掉

- 位置：`apps/web/src/features/proactive/components/OutcomeReportPanel.tsx:19-28,35-41`
- 问题：缺失的 `notDoneItems`、`undoOrContinue`、`suggestedNextActions`、`verifications` 与明确空数组都变成同一种 UI。`undoOrContinue` 缺失时还默认 `canRollback:false`，再显示“外部不可逆动作”的解释。
- 风险：系统无法区分“后端没有接入”“明确没有项目”“确实不可回滚”，会把未知状态误报为事实。
- 修法：保留三态字段模型。缺失显示“未接入/未提供”，null 显示“明确没有”，值才渲染业务内容。不可回滚原因缺失时必须显示“原因未提供”，不能推断为外部不可逆。

### P1-4 风险分数缺失会被画成 0% 绿色条

- 位置：`apps/web/src/features/proactive/components/RiskScoreMeter.tsx:6-13`
- 问题：`value` 为 null 时文字显示 `—`，但颜色条件使用 `(value ?? 0)`，最终得到绿色 tone，宽度为 0%。
- 风险：未知风险被视觉上当成低风险，和“未知不归零”原则冲突。
- 修法：null 时使用中性灰色和 `UNKNOWN`，禁用成功/低风险色，并显示“风险未提供”。

### P1-5 检查点 hard-stop 仍可显示批准动作

- 位置：`apps/web/src/features/proactive/components/CheckpointPanel.tsx:48-50,63`
- 问题：只有 `untrusted_instruction_detected` 特判过滤 `approve`。其他 `hard_pause` 或 `hardStopReasons` 仍可显示批准按钮。
- 风险：UI 给出绕过硬停的可见入口，虽然服务端可能拒绝，但前端语义已经误导用户。
- 修法：任何 `hard_pause` 或非空 `hardStopReasons` 都过滤不被允许的高风险动作，并显示具体原因。注入检查点再额外禁止 approve。

### P1-6 未接入 SSE/事件订阅，主动状态不会实时更新

- 位置：`apps/web/src/features/proactive/api-client.ts:14-66`、`apps/web/src/features/proactive/store.ts:80-91`
- 问题：前端只有一次 snapshot fetch，没有 `EventSource`、游标、断线续传或事件合并。
- 风险：Step 5 已提供事件流，但 Wave 2 UI 仍是进入页面时的静态快照，检查点打开、报告就绪和触发器 fired 不会实时进入 HUD。
- 修法：Store 建立 owner-scoped SSE 订阅，按 `Last-Event-ID`/cursor 恢复，事件先更新内存投影再保留最后有效快照。

### P1-7 触发器编辑器的必填字段口径与计划不一致

- 位置：`apps/web/src/features/proactive/components/TriggerEditorDrawer.tsx:36,41,52`
- 问题：计划要求 8 项必填，组件的 `REQUIRED` 实际列出 11 项，且 retryPolicy/notifyPolicy 分支永远返回 false，不做真实校验。界面仍显示“8 项必填已完成”。
- 风险：用户看到的合规数量、保存条件和后端契约不一致。
- 修法：按真实 8 项定义 schema，明确哪些字段由模板安全预填，逐项校验数值范围和结构，不用常量文案伪装完成。

### P1-8 触发器编辑没有真实站点列表

- 位置：`apps/web/src/pages/workbench/index.tsx:219`
- 问题：父层把 `stations={[]}` 传给 `TriggersWorkbench`。模板生成的 `stationId` 为空，编辑器 select 没有选项，保存会被 stationId 缺失校验挡住。
- 风险：Step 11 的创建触发器链路在真实入口无法完成。
- 修法：从 `useWorkbench().state.snapshot` 派生真实站点，传入稳定 key/name，空站点时显示明确的不可创建状态。

### P1-9 结果报告人工决策和后续动作被接成空函数

- 位置：`apps/web/src/pages/workbench/index.tsx:218`
- 问题：`onResolveHumanDecision={() => undefined}` 与 `onTriggerFollowup={() => undefined}`。按钮能点击，但不会改变状态、提交决策或打开后续流程。
- 风险：可证明结果报告中的“待人工决定”和“继续”是静态假动作。
- 修法：接入 Store/API 的幂等决策操作，完成后更新报告投影并给出成功/失败状态。

### P1-10 unknown status 被误映射为 failed

- 位置：`apps/web/src/features/proactive/components/OutcomeReportPanel.tsx:16,34`
- 问题：除几个已知 status 外全部进入 Failed 文案与琥珀/红色展示。未知、缺失、未来 status 都会被当作失败。
- 风险：未知结果被误报为失败，破坏对账语义。
- 修法：增加显式 `unknown` 状态，显示“状态未识别，需要对账”，不显示成功或失败结论。

### P1-11 API 响应没有运行时结构校验

- 位置：`apps/web/src/features/proactive/api-client.ts:20-21,29,37,53,61`
- 问题：所有 JSON 直接 cast 成主动类型，缺字段、错误类型和未知动作不会在边界被识别。
- 风险：后端字段缺失会沿着可选字段默认路径进入 UI，触发三态和 fail-closed 问题。
- 修法：复用 `@pa/contracts` parser 或建立前端边界 parser，区分 invalid payload、offline 和 valid empty。

## P2 问题

### P2-1 HUD 不是样稿中的右上浮层，也没有玻璃层

- 位置：`apps/web/src/features/proactive/components/FloatingInterventionHud.tsx:19-29`、`apps/web/src/pages/workbench/index.tsx:214-219`
- 问题：组件被插入右侧 Session 普通流布局，使用实色 `bg-card`/`bg-destructive/5`，没有样稿要求的右上悬浮、背景压暗、`backdrop-filter` 和玻璃层边界。
- 风险：值班时无法形成唯一聚焦的介入层，视觉层级与 01/02 样稿偏差明显。
- 修法：把 HUD 挂到工作台相对定位根节点，增加仅浮层使用的玻璃样式，正文保持不透明，并在 `prefers-reduced-transparency` 回退实底。

### P2-2 意图契约卡丢失样稿的关键假设、执行计划和风险分解

- 位置：`apps/web/src/features/proactive/components/IntentContractCard.tsx:54-66`
- 问题：样稿必显目标、成功标准、我会/不会处理、唯一澄清问题，折叠层还保留关键假设和执行计划。当前实现没有渲染 `assumptions`、`plannedSteps`，也没有风险公式的四维分解和经验返工对比。
- 风险：用户无法核对为什么得到当前风险结论，样稿的三层披露被缩成一张普通卡。
- 修法：保留必显边界和问题，增加默认折叠的假设/计划摘要，提供四维风险分解和 stale context 入口。

### P2-3 检查点面板缺少样稿的队列切换与快捷键分组

- 位置：`apps/web/src/features/proactive/components/CheckpointPanel.tsx:22-63`
- 问题：样稿有 `1 / N` 检查点切换、触发编号、三栏“为什么停在这里”、1–4 主决策与 5–7 次控制。当前只有普通按钮网格，没有队列切换和键盘数字动作。
- 修法：在浮层外壳加入排序后的队列切换，给七种动作稳定快捷键，并让当前焦点和推荐动作可见。

### P2-4 触发器工作台缺少 7 天回放模拟

- 位置：`apps/web/src/features/proactive/components/TriggersWorkbench.tsx:26`、`TriggerEditorDrawer.tsx:43,53`
- 问题：样稿要求模板、渐进披露和右侧真实历史回放。当前只有模板、编辑器和 JSON dry-run 输出，没有历史事件回放、触发次数、成本或夜间打扰对比。
- 修法：接入后端 dry-run/audit 数据，展示裸跑与当前护栏的对比，避免把“填配置”做成静态表单。

### P2-5 自动开工阈值和风险色阶分散定义

- 位置：`IntentContractCard.tsx:28-31`、`RiskScoreMeter.tsx:7-8`
- 问题：`score < 16`、`<40`、`>=70` 分散在两个组件内，没有共享常量。缺失值还在 RiskScoreMeter 走 `(value ?? 0)`。
- 修法：由风险契约导出阈值和判定 helper，UI 只消费后端 decision 与 helper 结果，避免未来改一处漏一处。

### P2-6 组件文案大量绕过 `t()`

- 位置：`IntentContractCard.tsx:55-66`、`CheckpointPanel.tsx:23-29,62-63`、`OutcomeReportPanel.tsx:16,34-42`、`TriggerEditorDrawer.tsx:44-55`
- 问题：标题、按钮、输入 placeholder、风险级别、动作后果和注释文本直接写英文/中文。Outcome/Trigger 的 copy helper 依赖不存在的 key 再回退到组件内硬编码。
- 风险：新增语言无法覆盖，和项目“文案走 t()”的门禁不一致。
- 修法：补齐 `en.ts`/`zh-CN.ts` key，组件只传 key 和变量，不在组件内保留第二份文案真源。

### P2-7 动效没有完整响应 reduced-motion

- 位置：`RiskScoreMeter.tsx:12`、`OutcomeReportPanel.tsx:39`
- 问题：风险条始终使用 `transition-[width]`，验证折叠箭头只写 `motion-reduce:transition-none`，旋转本身没有统一 reduced-motion 规则。
- 修法：用 `motion-safe` 包住过渡，`motion-reduce` 下静态显示，统一经过 motion quality 检查。

### P2-8 触发器编辑器关闭后没有焦点返回

- 位置：`TriggersWorkbench.tsx:24-26`、`TriggerEditorDrawer.tsx:44`
- 问题：抽屉关闭只设置 `open=false`，没有保存打开按钮 ref，也没有将焦点返回触发源。
- 修法：使用 dialog/drawer 的 focus return 机制，关闭、保存和 Escape 都回到原按钮。

## P3 问题

### P3-1 全局快捷键监听缺少 contenteditable/作用域判断

- 位置：`IntentContractCard.tsx:38-47`
- 问题：组件每次渲染都重新绑定 window keydown，且只排除 input/textarea，不排除 select、contenteditable 或其他弹层。
- 修法：使用稳定 callback 与依赖数组，排除所有可编辑目标，并把快捷键限制在当前卡片聚焦范围。

### P3-2 mock fixture 与真实组件共用生产 Store 文件

- 位置：`apps/web/src/features/proactive/store.ts:57-74,83-85`
- 问题：mock 契约、检查点、固定时间和英文目标直接存在生产 Store 模块，并由 query 参数全局切换。已有 mock 入口可以接受 fixture，但当前组件没有显式隔离 fixture 层。
- 修法：将 fixture 放入测试/演示适配器，由显式 transport 注入，生产 Store 只消费 API 投影。

## 九项专项结论

1. **数据真不真**：非 mock API 路径没有本地业务假数据，但 Store 中存在生产模块内的固定 mock fixture。触发器组件还提供 `fire` 默认 dry-run 假结果。
2. **三态语义**：未满足。API 浅合并、Store 清空快照、报告默认空数组/不可回滚对象，都会把缺失压成明确无。
3. **风险门禁一致性**：未满足。16、40、70 分散，缺失风险被 meter 当作 0% 绿色；hard-stop 仍可能显示批准；未知 checkpoint 默认全动作。
4. **注入隔离**：`PromptInjectionView` 使用 `<pre>`，React 会按纯文本转义，未发现 HTML 渲染路径；并且 `CheckpointPanel` 对该 kind 过滤 approve。这一项实现方向正确，但未知 kind 的默认 approve 仍是旁路风险。
5. **低风险自动开工**：条件表达式包含无澄清问题、无 hard-stop、score < 16 和正倒计时，Esc 可置 paused。缺失 score 不会自动开工。仍需补单测证明倒计时不会因重渲染重复提交。
6. **撤销流**：有快照时二次确认，无快照时不显示破坏性按钮；但报告字段缺失会被误显示为“外部不可逆”，需要修正三态。检查点 rollback 的解释在按钮 disabled 时不可达。
7. **样稿偏差**：契约卡缺假设/执行计划/风险公式；检查点缺队列切换/数字快捷键/玻璃浮层；触发器缺 7 天回放和真实历史对比；HUD 位于右栏普通流而不是右上浮层。
8. **令牌与文案**：未见业务组件内联 hex，样式主要走语义 token；但存在大量直接写入的中英文文案和不存在 key 的 fallback，需统一补齐 i18n。
9. **可访问性**：原生 button/input 大多可 Tab，Prompt injection 文本可读；抽屉无焦点返回，快捷键作用域过宽，风险与状态仍大量依赖颜色且缺少统一文本/图标语义。

## 预判验收会挂在哪

1. 全链路 E2E 会在结果报告/触发器入口挂起，因为当前 HUD 只能打开契约或检查点。
2. 检查点改方向/限范围断言会发现 `scopePatch` 和 `note` 没有到达 Store/API。
3. 未知检查点安全降级测试会发现默认动作包含 approve。
4. 离线只读测试会发现最后快照被清空，且重复 resolution 无法用原 id 重试。
5. 三态数据测试会发现缺失报告被渲染成空报告或不可逆任务。
6. 触发器创建测试会发现工作台传入空 stations，保存无法完成。
7. 文案/视觉回归会发现 HUD 不在右上、没有玻璃层，契约卡和检查点浮层缺少样稿信息槽。
8. reduced-motion 检查可能捕获风险条 width transition 和验证箭头旋转。

## 建议修法优先级

1. **先修安全边界**：未知 checkpoint 只允许 defer/reject，所有 hard-stop 禁止 approve，父层完整转发 resolution 参数。
2. **再修状态可靠性**：保留离线快照，区分 missing/null/value，保留原 resolution id 可重试，给 API 响应加运行时解析。
3. **恢复真实可达链路**：把 outcome/triggers 接到 inspector，传真实 stations，接通人工决策和后续动作。
4. **补样稿信息层级**：右上玻璃 HUD、队列切换、快捷键分组、假设/计划/风险分解、7 天 dry-run 回放。
5. **最后做一致性卫生**：集中风险阈值、补齐 i18n、处理 reduced-motion、焦点返回和可编辑目标快捷键。

## 修复表

本轮按用户要求只读自查，不修改代码，因此没有可提交的 bug 修复。上面的每条问题都给出了复现/定位依据和建议修法，待机器负载恢复后由后续修复任务逐项落地。

| # | 发现 | 严重度 | 复现方式 | 修复 sha | 验证输出 | 不修的原因 |
|---|---|---|---|---|---|---|
| 1 | 未知 checkpoint 默认七动作 | P0 | 读 `CheckpointPanel.tsx:49-50` | — | 未运行测试（本轮禁止） | 只读审计，留待修复任务 |
| 2 | 父层丢弃 scopePatch/note | P0 | 读 `workbench/index.tsx:217` | — | 未运行测试（本轮禁止） | 只读审计，留待修复任务 |
| 3 | outcome/triggers 无入口 | P0 | 读 `workbench/index.tsx:215-219` | — | 未运行 E2E（本轮禁止） | 只读审计，留待修复任务 |
| 4 | 离线快照被清空 | P1 | 读 `api-client.ts:19-24` 与 `store.ts:15` | — | 未运行测试（本轮禁止） | 只读审计，留待修复任务 |
| 5 | 缺失风险被显示为绿色 0% | P1 | 读 `RiskScoreMeter.tsx:6-13` | — | 未运行测试（本轮禁止） | 只读审计，留待修复任务 |
| 6 | 报告三态被默认值吞掉 | P1 | 读 `OutcomeReportPanel.tsx:19-28` | — | 未运行测试（本轮禁止） | 只读审计，留待修复任务 |
| 7 | 触发器 stations 为空 | P1 | 读 `workbench/index.tsx:219` | — | 未运行 E2E（本轮禁止） | 只读审计，留待修复任务 |

## 本轮证据边界

- 已读：Wave 2 主动组件、`types.ts`、`api-client.ts`、`selectors.ts`、`store.ts`、工作台挂载点、主动 E2E 文件，以及样稿/调研内容。
- 未运行：`bun run build`、`bun run verify`、任何 Playwright 命令。
- 未修改：`apps/web`、`packages/ui-kit`、`apps/web/tests` 及其他非 docs 路径。
