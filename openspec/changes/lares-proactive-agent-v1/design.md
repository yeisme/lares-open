# 设计：Lares 主动 Agent v1

## 来源与 Herdr 边界

[主仓字段映射](../../../docs/architecture/proactive-field-map.md) 记录服务端六态和六处原始投影缺口。Step 0–11 与七步协议的映射来自本机实施计划（`~/herdr-survey/lares-implementation-plan.md`，第 16–411 行为能力设计，第 418 行起为执行步骤）。计划引用的研究 `~/herdr-survey/lares-design-proactive-agent-research.md` 第五节给出触发、最小上下文、意图契约、风险判定、先计划后副作用、检查点及结果验证的顺序。Lares 用 `contextRefs` 和 `plannedSteps[].actionClass` 承载其中两步，其余五步分别对应五项能力。

指定的 `docs/herdr/PROACTIVE-AGENT-PROTOCOL.md` 在 Lares 工作树、可见 Git 历史及本机调查目录中未找到。逐字段对齐依赖 Herdr 原文。当前决定以 `adaptAgentProjection` 消费既有 Herdr 身份和运行态，Lares 管理工作流记录及 owner 分域，执行器保留执行帧。上游原文到位后须核对字段、事件顺序、权限来源与续接凭据，才能结案。

## 意图与风险打断

`intent-contract.ts` 的六个执行前必填字段是 `goal`、`successCriteria`、`inScope`、`outOfScope`、`plannedSteps` 和 `assumptions`。目标和成功标准、排除范围有非空约束，其他三组数组可显式为空。另有上下文、一个可空的澄清问题、风险评估引用、站点与 Run 身份。Zod 解析器与工作流入口是两层。当前 `createIntentContract` 接受类型化 draft 并创建待确认版本，入口接线仍需保证解析和风险评估先于启动。

`risk-evaluator.ts` 计算 `uncertainty × errorImpact × irreversibility × externalImpact`，各维为 1–4，分数为 `Math.round(((raw - 1) / 255) * 100)`。乘积让多维风险同时升高时更早触发打断。16/40/70 是实施计划选定的注意力分流阈值，从静默继续逐级增加可见提示、范围审阅与人工批准。六个计划案例和边界测试约束分流，当前没有生产校准数据。

| 分数 | 返回值 | 设计意图 |
| --- | --- | --- |
| 0–15 | `auto_proceed` | 允许低风险、无待澄清问题的工作自动继续 |
| 16–39 | `proceed_with_notice` | 提示用户，观察和准备可继续，副作用前复检 |
| 40–69 | `soft_pause` | 给出预览与影响面，交由用户确认 |
| 70–100 | `hard_pause` | 暂停并等待人工处置 |
| 任意 | `hard_pause` | 命中任一 Hard-Stop |

七类 Hard-Stop 是 `external_send`（对外发送）、`destructive_mutation`（破坏性写入）、`financial_commit`（资金或交易承诺）、`prod_deploy_or_merge`（生产部署或合并）、`sensitive_read`（敏感访问）、`security_acl_change`（权限或安全配置变更）及 `irreversible_other`（其他不可逆副作用）。即使风险乘积很低，授权、外部承诺与不可撤销性仍要求显式人工决定。评估器消费调用方检测的原因，并在明确不可逆的副作用上补充 `irreversible_other`。缺少动作声明时按 `side_effect` 和 `uncertainty=3` 计分，其余缺失维度为 1。低分仍有可能产生，因此调用方必须提供真实的动作与风险证据。

`canAutoProceed` 同时检查澄清问题和 Hard-Stop。当前 resolve 服务对 `hard:` 前缀的风险引用拦截 `skip`；它尚未查找真实评分快照、保存澄清回答或按 `observe_only` 裁剪计划。接入执行器前，这些入口判定仍需补齐。

## 续接、幂等与 owner

意图契约用 `expectedVersion` 做当前存储内的版本校验，过期请求得到 `409 VERSION_CONFLICT`。检查点在同一 owner store 中以 `resolutionId` 回放首次返回值，解析写入一次，事件只发布一次。调用方为每个处置分配独立键并在重试中复用。任何 `resolved` 处置均返回原 `continuationToken`，`defer` 返回 `null`。令牌标识原执行帧，执行器后续仍须根据处置区分批准、拒绝、回滚与只读续接。

`ProactiveStore` 接收 DB 时按 `proactive:<owner>` 持久化快照、事件、审计与回放记录，PGlite 重启测试覆盖待确认契约和打开的检查点。当前 `http-routes.ts` 以控制面实例及请求 owner 取得内存 store。HTTP 重启恢复和多实例协调尚待接线。结果服务的回滚入口保存审计 ID 与报告状态，实际快照恢复仍依赖执行器。已创建报告可由 ID 或 Run ID 查询，SSE 用 owner 内事件序列支持游标重放，非法游标返回 `410 cursor_expired`。

## 触发器的唤醒边界

暂停、次数耗尽、退避、去重、普通静默策略可提前结束评估。其余路径在发出 `fire` 之前调用 `evaluateRisk`。硬停分支打开 `first_external_write` 检查点，保持运行计数并返回 `quiet_queued`，此时结果中的 `runId` 实际为检查点 ID。静默窗内 `urgent_hard_stop_only` 允许呈现硬停，其余评估返回 `quiet_dropped`。

当前 `fire` 分支分配候选 Run ID 并写调度统计。它尚未接入实际唤醒，且仍可能为 `soft_pause` 返回 `fire`。实际派发前必须满足风险决策及适用的契约确认，软停和硬停均须走人工处置。当前调度层验证条件、检查频率、终止条件和通知规则的结构。常驻事件接入、实际条件求值、静默队列补跑和通知执行属于未完成工作。现有 dry-run 复用评估并回退部分计数，会留下审计且可能更改其他状态，纯只读验收保持开放。

## 八态、站点子签与提示词注入隔离

`packages/ui-kit/src/monitor.tsx` 的 `MonitorState` 维护 `working/waiting/blocked/lost/unknown/idle/offline/done` 和既有图例色。适配器保留 `rawPhase`，未知、断线与事件丢失在 canonical phase 中归为 `error`；近期运行引用缺省归为 `null`。园区 `buildVillage` 将待确意图和检查点写入独立 `station.proactive`，站牌可以显示「受阻 · 首次外写」之类的第二层子签。报告验证语义也沿用这层展示，既有八态图例保持八种颜色。当前站牌接入已覆盖契约和检查点，报告印记与联调验收见任务表。

`PromptInjectionView.tsx` 通过 React 将 `rawContent`、`content` 或 JSON 文本作为 `<pre>` 子节点保留。外部内容因此保持可审阅证据，浏览器不会执行其 HTML 或生成为可点链接。`CheckpointPanel` 滤去该类检查点的 `approve`，工作流服务也独立拒绝这项处置。展示隔离与后端授权各守一层，外部内容检测器的接线与测试仍见 Step 9。

## 与实施计划的差异

| 计划行为 | 当前可定位行为与取舍 |
| --- | --- |
| 启动前验证意图与风险，按范围续跑 | 合同解析与评分已实现。工作流存储的版本校验和返回原令牌已实现。真实执行入口、权限绑定与执行器消费待验收 |
| 触发源、静默补跑与真实派发 | 四类 schema 共用事件评估入口。已实现去重、静默判定、退避、封顶及硬停检查点。实际派发依赖可信风险输入 |
| 结构化结果与可回滚快照 | HTTP 支持报告提交、重放、查询与回滚审计，undo 对象携带快照 ID 或不可回滚原因。真实快照恢复待联调 |
| SSE 重连与断网只读 | HTTP 支持游标重放和 owner 隔离，Web 当前以 snapshot 加载为主。实时订阅、错误恢复和现场验收保持开放 |

## 与 herdr 协议的差异与取舍

### 对账基准与证据边界

本节按任务提供的 agy 摘要对账。任务指定的原文路径 `~/yunwan/docs/herdr/PROACTIVE-AGENT-PROTOCOL.md` 在当前 s101 上不存在，`ls ~/yunwan/docs/herdr/` 返回 `No such file or directory`。因此以下内容是摘要对账，不声称完成 324 行原文的逐行校验。摘要基准包括 `herdr.intent/v1`、意图字段、每日 8 次干扰预算、CP-SCOPE/CP-FORK/CP-COST/CP-EXTERNAL 四类检查点、结果契约的 `rollback.cmd`，以及 `HERDR_INTENT_CONTRACT`、`HERDR_ATTENTION_BUDGET`、`HERDR_RESULT_CONTRACT` 三个开关。

### 一致项

| herdr 摘要语义 | Lares 证据 | 判断 |
| --- | --- | --- |
| 复述目标并定义成功标准 | `packages/contracts/src/proactive/intent-contract.ts` 的 `goal`、`successCriteria` 和解析器，及 `server/src/proactive/workflow-engine.ts` 的待确认契约 | 一致。两边都把执行前意图显式化并要求可验证标准，保留在 Step 1。 |
| `in_scope` 与 `out_of_scope` 边界 | Lares 的 `inScope`、`outOfScope`，后者最少一项，合同测试拒绝空排除范围 | 语义一致，命名因 TypeScript 采用 camelCase。继续由 Step 1 维护。 |
| 假设和最多一个关键问题 | Lares 的 `assumptions` 与单个可空 `clarifyingQuestion` | 部分一致。单对象对应 `key_question`，Lares 额外保存选项和答案。 |
| 三类动作 | herdr 的 `action_class` 对应 `plannedSteps[].actionClass`，值为 `observe`、`prepare`、`side_effect` | 一致。缺失声明时 Lares 保守按 `side_effect`。 |
| 四维风险决定门禁 | herdr 用四维 `risk_score` 决定 gate，Lares 的 `RiskAssessment` 保存四维、乘积、归一化分数、理由和决策 | 风险模型一致，Lares 额外提供可审计维度和理由，Step 2 已实现。 |
| 暂停、人工决定、从原上下文继续 | 两边都保存检查点证据并在决定后恢复 | 控制循环一致。Lares 用 `resolutionId` 与 `continuationToken` 实现幂等和续接，Step 3 已实现。 |
| 结果区分确定、假设、未做和验证 | herdr 结果契约和 Lares `OutcomeReport` 都要求结果证据和边界说明 | 目标一致。Lares 额外要求未完成原因、验证状态和待人工决定，Step 5 已实现。 |

### Lares 有而 herdr 摘要没有

| Lares 语义 | 当前证据 | 是否补入 herdr 对齐层 | 判断与归属 |
| --- | --- | --- | --- |
| 七类 Hard-Stop | `HARD_STOP_REASONS` 覆盖外发、破坏性写入、资金、生产、敏感读取、权限变更和其他不可逆副作用 | 不把七项改写成四类协议字段 | Lares 是产品控制面，需要更细的权限、生产和资金边界。Step 2 的 adapter 映射可收敛为外部副作用类别，但保留原始原因。 |
| 16/40/70/100 分流阈值 | `decisionForScore` 返回四档决策，测试覆盖 15/16、39/40、69/70 | 不写成 herdr 工具端固定阈值 | 这是 Lares 产品的注意力和审批策略，受 UX、owner 权限和执行器能力影响。Step 2 只在边界传递决策和理由。 |
| 七类细粒度检查点 | `CHECKPOINT_KINDS` 包含分叉、首次外写、假设冲突、影响范围、注入、预算和不可验证 | 不强行让 herdr 变成七类 | herdr 四类是本地执行协议的粗粒度分类，Lares 还承担 UI 证据和注入隔离。Step 3/9 映射 SCOPE→blast/assumption、FORK→branch、COST→cost、EXTERNAL→first_external_write，注入和验证保留为 Lares 子类。 |
| 七种处置 | `approve`、`reject`、`redirect`、`restrict_scope`、`rollback_step`、`defer`、`observe_only` | 不下沉为 herdr 必填动作集合 | 产品界面需要方向、限权和只读处置。adapter 可转换成批准、拒绝或续接参数，原处置保留在 Lares 审计中，归属 Step 3。 |
| owner-scoped HTTP/SSE 与游标 | `server/src/proactive/http-routes.ts` 按 owner store 服务，SSE 支持游标和 410 过期 | 不补进 herdr 本地协议 | 这是 Lares 多用户控制面边界，本地协议不需要复制 HTTP 资源模型，归属 Step 5。 |
| 七段结果、不可回滚原因和回滚审计 | `OutcomeReport` 七组结果字段，服务拒绝空 `rollbackPreview` 并记录回滚审计 | 不要求 herdr 复制完整报告 | Lares 面向产品用户提供证据面板，Herdr 只需提供可引用的执行结果和回滚能力，归属 Step 5/10。 |

### herdr 摘要有而 Lares 当前没有

| herdr 语义 | Lares 当前状态 | 是否补入 | 判断与归属 |
| --- | --- | --- | --- |
| `herdr.intent/v1` envelope 与 `goal_restate`、`success_criteria`、`in_scope`、`out_of_scope`、`assumptions`、`key_question`、`action_class`、`risk_score` 字段 | Lares 有对应语义，但使用 `goal`、`successCriteria`、`inScope`、`outOfScope`、`clarifyingQuestion`、步骤级 action class 和 `riskAssessmentId` | 应补兼容映射，不重命名内部合同 | Step 1 增加 adapter/schema mapping，消费或生成 `herdr.intent/v1` 时保留原字段和版本，避免破坏现有客户端。 |
| 每日 8 次干扰预算，超出降级 digest | Lares 没有日预算、计数器、digest 或注意力账本 | 有条件补入，不改变风险分 | 在 Step 4 触发器和 Step 6 store 增加按 owner/day 的预算状态。超预算只聚合通知，不绕过 Hard-Stop，也不把检查点变成 digest。 |
| CP-SCOPE/CP-FORK/CP-COST/CP-EXTERNAL | Lares 有七类细粒度检查点，没有协议级四类名称 | 补映射字段，不新增第二套状态机 | Step 3 增加 `protocolKind` 映射。注入和验证保留为 Lares 扩展，并声明扩展不可被 herdr 忽略。 |
| 结果 `rollback.cmd` | Lares 只有 `rollbackSnapshotId`、`rollbackPreview`、回滚 endpoint 和 auditId，没有命令字符串 | 不直接把命令字符串放进产品报告 | Step 5/10 增加受信任 rollback action reference 或 capability，拒绝任意 shell 命令。若 Herdr 必须提供 `rollback.cmd`，adapter 将其封装为 allowlist action reference，并保存脱敏引用。 |
| 三个环境回滚开关 | Lares 没有读取或解释 `HERDR_INTENT_CONTRACT`、`HERDR_ATTENTION_BUDGET`、`HERDR_RESULT_CONTRACT` | 不在 Lares 产品代码中复制环境变量 | Step 0/1 的 adapter capability handshake 报告协议版本和开关状态。Lares 使用自己的 capability/feature flag，缺失能力时显示未接入，不静默假装兼容。 |

### 结论

两份协议不必同构，但分歧必须留痕。Herdr 摘要偏向本地执行工具的紧凑协议和每日注意力预算，Lares 偏向 owner-scoped 产品控制面、细粒度安全门禁、可审计 UI 证据和多种人工处置。应补的是边界 adapter、协议版本映射、四类检查点映射、受信任回滚 action reference 和产品侧注意力预算，而不是复制字段、颜色或状态机。固定环境变量和任意 `rollback.cmd` 保留为明确差异，理由是 Lares 不能把本地环境开关当成产品合同，也不能把未经 allowlist 的命令暴露为可执行副作用。
