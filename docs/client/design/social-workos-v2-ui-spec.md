status: frozen
owner: agent/lares
updated: 2026-11-19
openspec: —

# 社交化粘性 WorkOS v2 UI 规格

本文是 `personal-assistant-social-workos-surfaces-v2` 的前端界面规格，对应后端变更 `personal-assistant-social-workos-backend-v2`。目标：把调度台之上的"冷 ERP 表单"换成可社交、可回访的工作面，同一套引擎承载 🏢 公司 / 🏡 家庭 / 🏘️ 小镇三类空间。

不变量：不做游戏场景首页取代 `#/dispatch`；不用橙色强调；选中不画彩色竖条；不写裸 CSS 选择器；不写十六进制颜色；`unknown` / `reconcile_required` 只给「对账」；Bot `queued`、Herdr `working`、单个 Run 终态都不等于 Goal 完成。

## 0. 路由与能力

| 路由 | 状态 | 说明 |
| --- | --- | --- |
| `#/dispatch` | 既有 | 顶部挂 Live Stage（strip/split） |
| `#/bots` | 既有 | 顶部挂 Live Stage；Bot 详情增加「基因工坊」；群聊升级 |
| `#/quests` | 既有 | 增加 kanban / dag / timebox 三视图与授权租约条 |
| `#/stage` | 新增 | 独立舞台页，默认 theater |
| `#/market` | 新增 | 人才 / 组织包 / 应用与衣橱 |
| `#/apps` | 兼容 | 重定向到 `#/market?tab=apps` |

能力开关：`capabilities.features.social_workos_v2 === true` 才渲染本规格新增入口。未声明时：入口隐藏，既有页面保持原样；显式访问 `#/stage`、`#/market` 显示「控制面未声明社交工作台能力」阻断态，写入口全部禁用。`?mode=mock` 时由契约派生场景声明该能力。

## 1. HTTP 表面（后端拥有，两端文档一致）

基路径 `/v1`。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET / POST | `/v1/social/spaces` | 空间列表 / 新建空间（选 company、family、town 包） |
| GET | `/v1/social/spaces/:space_ref` | 空间快照 |
| GET | `/v1/social/spaces/:space_ref/stage` | 舞台座位与活动状态 |
| GET / PATCH | `/v1/social/bots/:bot_ref/genome` | 读取 / 修改基因，PATCH 带 `If-Match` |
| POST | `/v1/social/bots/:bot_ref/promotion/approve` | 人工批准晋升 |
| POST | `/v1/social/groups/:group_ref/messages` | 群消息（含仪式命令） |
| GET | `/v1/social/groups/:group_ref/orchestration` | 编排状态：模式、连续 bot 轮数、悬挂裁决 |
| POST | `/v1/social/groups/:group_ref/rulings` | 提交人工裁决 |
| POST | `/v1/social/spaces/:space_ref/serendipity/tick` | 触发一次偶遇检查 |
| GET | `/v1/market/blueprints` | 人才蓝图 |
| GET | `/v1/market/org-packs` | 组织包 |
| POST | `/v1/market/import` | 导入签名 JSON（失败闭合） |
| POST | `/v1/market/tryout` | 沙盒面试（零写权限） |
| POST | `/v1/market/install` | 安装，带 `Idempotency-Key` |
| POST | `/v1/canvas/:doc_ref/proposals` | 画布提案，产出有序 hunk |
| POST | `/v1/canvas/:doc_ref/hunks/:hunk_id/decision` | 接受 / 拒绝 hunk，带 `If-Match` |
| POST / GET | `/v1/missions` | 创建 / 列出任务 |
| POST | `/v1/leases` | 创建会话授权租约 |
| POST | `/v1/leases/kill` | 顶栏一键终止租约 |
| GET | `/v1/rhythm/brief?space_ref=&kind=morning\|eod` | 晨报 / 昨日小记 |
| GET / POST / PATCH | `/v1/taste/rules` | 口味规则 |
| POST | `/v1/playbooks/extract` | 从成功 Run / 群聊提取 SOP |

所有解析器失败闭合：未知枚举回落安全默认值；疑似密钥（`sk-` 等）在进入状态前剥离；`locked` 时非 public 内容只留 `redacted_preview`。

## 2. Bot 基因工坊

入口：`#/bots` Bot 详情的「基因」页签，及舞台上点击角色。布局为左侧 SectionNav（六层）+ 右侧表单 + 预览区。

### 2.1 六层

| 层 | 内容 | 控件 |
| --- | --- | --- |
| 外观 appearance | 头、躯干、四肢、耳、配色、表情、≤3 配饰、岗位道具 `station_prop` | ui-kit `Select` + 色板 + 配饰多选；预览为 SVG 与 turntable |
| 灵魂 soul | `archetype` 六选一、`tone` 四选一、座右铭 ≤80 字、红线 ≤6 条 | 分段控件 + 文本框 + 列表；红线提示"会编译为系统约束，不会被记录原文" |
| 章程 charter | 所属空间、部门、职位、汇报线（我 / 某 Bot）、交付契约 | Select + 文本 |
| 装备 loadout | 运行时、模型档位、技能、MCP 工具范围、连接器 | Select + 多选；缺失的连接器进「就绪清单」 |
| 薪酬护栏 compensation_guard | 日预算、今日已花、自主上限 0/1/2、超额策略 | 数字输入 + 分段；已花未知显示「未知」，绝不显示 0 |
| 履历 career | 记忆域、完成任务数、一次通过率、口味命中、职级 L1–L4 | 只读；满足阈值出现晋升提案卡 |

保存使用 `PATCH …/genome` 与 `If-Match`；409 `revision_conflict` 显示"已被他处修改"并提供重新载入，不覆盖。字段错误在字段旁就地显示。

### 2.2 Turntable（懒加载三维预览）

- 仅在基因工坊的「三维预览」展开时 `import('three')` 与 GLTFLoader，复用现有 `ModelTurntable`；其他任何页面不加载 three。
- `model_ref` 对应的 GLB 须 ≤12MiB、Y-up（cli/forma 规格）；超限或解析失败回退 SVG 预览并提示原因，不阻断保存。
- 关闭面板、切换 Bot、离开路由时必须 dispose：几何体、材质、纹理、渲染器、动画帧与 `ResizeObserver`；不对 WebGL 上下文调用 `forceContextLoss`。
- 减少动效时转台不自转，只允许拖动。

### 2.3 晋升

阈值满足后在履历层出现 PromotionProposal 卡：现职级、拟晋升职级、依据（完成数、通过率、口味命中）。按钮"批准晋升"调用 `promotion/approve`，成功后触发 `GameMoments.stamp` 与 `celebrate`（减少动效时仅静态印章）。晋升解锁群 Lead 资格与更高并发；解锁由后端回传，客户端不自行推导。

## 3. 2.5D 等距舞台

### 3.1 模式

| 模式 | 高度 | 位置 | 说明 |
| --- | --- | --- | --- |
| strip | 44px | `#/dispatch`、`#/bots` 顶部、窄屏 | 座位条，每人一个头像点 + 状态形状 |
| split | 220px | 桌面默认 | 等距伴随剧场，可点击、可拖放 |
| theater | 全屏 | `#/stage` | 漫游与桌位布局 |

模式记入 UI 偏好（不含内容）。≤820px 强制 strip，横向可滚动，无页面级横向溢出。

### 3.2 六个区

1. 工位区：working；气泡显示工具/文件摘要；`locked` 时"工作中 · 已保护"。
2. 圆桌区：群讨论、`/standup`、`/debate`；成员聚拢，发言者脉冲，气泡逐字出现。
3. 待办柜台（Needs You）：`needs_you` 者举牌；点击展开就地回答卡，或 Tier 2 审批预览。
4. 档案架：记忆整理、昨日小记、Pinax 归档提案。
5. 休闲角：idle / off_duty；偶遇时两人在咖啡机旁头顶灯泡。
6. 对账湾：blocked / unknown，琥珀灯；点击只有"对账"或"回放"，绝不盲目重试。

区域与活动的映射由后端 `stage` 接口给出座位；客户端未知活动落入对账湾。

### 3.3 交互

- 把待办或文件拖到角色上：弹出轻确认"交给 X？"，确认后创建任务；拖到圆桌：打开群聊，由 Lead 拆分。
- 键盘等价：角色是 `button`，聚焦后 `Enter` 打开详情；`A` 打开"指派"选择器选择待办；圆桌 `button` 的 `Enter` 打开群聊；拖放使用 Pointer 事件（复用 `KanbanBoard`），不引入拖拽库。
- 舞台容器 `role="group"` + `aria-label="实时舞台"`；状态变化经一个 `aria-live="polite"` 区域播报，一次最多一条。

### 3.4 动效

动画只用 CSS 与 WAAPI 对 SVG 骨骼（扩展 `BotAppearance` 的十关节关键帧；新增 `discussing`、`off_duty` 状态槽）。移动 ≤320ms，位移用 transform。`prefers-reduced-motion: reduce`：角色换区只做淡入淡出，姿势静态，脉冲改为描边变化，逐字改为整句出现，灯泡不闪。

## 4. 空间切换与空间皮肤

左上角 Space Switcher（popover 列表，`role="menu"` + `menuitemradio`）。切换即时：丢弃上一空间的内存状态，按 `space_ref` 重新订阅 SSE；不同空间的名册、群聊、预算池、皮肤互不混用。首次进入：一个主空间，先选 company / family / town 包。

| 空间 | 皮肤 | 面板 | 默认群 |
| --- | --- | --- | --- |
| 公司 | 现代办公室：CEO 桌、工位矩阵、玻璃会议室、OKR 墙 | OKR 树；部门日报/周报 token 损益（花费 vs 被接受的交付）；SOP 交接流水线 | #高管总办 #研发交付群 #情报雷达群 |
| 家庭 | 暖木客厅/书房 | 冰箱贴；关怀日历（体检、账单、纪念日）；隐私分级：个人仅本人可见 vs `space_board` 全家 Bot 可读 | #客厅一家人 #家庭账本与采购 #健康与日程关怀 |
| 小镇 | 创意街区：悬赏榜、热点酒馆、剧本咖啡馆、视觉工坊、放映室、学者图书馆 | 悬赏榜：镇长发布，工坊提交 ≤100 字的投标和预算估计，镇长选标后自动建项目剧组群 | #小镇中心广场 #悬赏揭榜大厅 #跨工坊剧组 |

皮肤只改 `data-space-skin` 对应的语义变量，不引入新的硬编码颜色。家庭隐私分级用文字标签"仅本人 / 全家可读"并配锁形状，不只靠颜色。

## 5. 群聊编排界面

位置：`#/bots` 群聊（agent-team）。顶部为舞台 strip/split。

### 5.1 模式与熔断

- 模式：`lead_moderated`（默认）、`round_robin`、`free_mention`，在群头部分段控件切换。
- 连续 bot 对 bot 轮数显示为"自动轮 n/4"进度点；上限 `max_auto_turns` 默认 4，可配 1–6。
- 达到上限、分歧或越权：顶部出现熔断横幅"已暂停自动讨论，等你裁决"，下方出现裁决卡（`decision_matrix`）。绝不出现第 5 个后台轮次；横幅出现期间输入框仍可用，人发言即重置计数。

### 5.2 裁决卡

选项行（方案、利弊、预计花费，花费未知显示"未知"）+ 单选 + "裁决"按钮（调用 `rulings`）。提交后卡片变为已裁决摘要，Lead 继续。提交失败 409 时重新拉取 orchestration，不重试。

### 5.3 六个仪式

输入框以 `/` 触发 cmdk 列表，选中后变为语义 chip（带补全位）。

| 命令 | chip | 产出 |
| --- | --- | --- |
| `/standup` | 站会 | 3 行卡：昨日完成 / 进行中 / 阻塞（`standup_digest`） |
| `/split <目标>` | 拆分 | 依赖卡 `quest_plan`，认领后进入任务板 |
| `/debate <议题> @A @B` | 辩论 | 2–3 个 Bot 同一上下文快照，Lead 汇总表 |
| `/handoff @B` | 交接 | TeamHandoffPacket，含验证摘要与产物引用 |
| `/whisper @A` | 私语 | 打开右侧私语栏 |
| `/hire` | 招聘 | 在群内打开市场抽屉 |

私语栏（whisper rail）：右侧 320px，与群主线视觉分隔（底色与标题"仅你与 A 可见"），结论可勾选"同步回群"；关闭栏不丢草稿状态以外的任何内容，草稿不进 Web Storage。窄屏变全屏抽屉。

### 5.4 偶遇

每空间 `daily_serendipity_budget_units` 默认 1/天，可一键设为 0。只在空闲且有额度时产出一张"茶水间火花卡"，静默放入晨报/小镇日报；不弹窗，不产生未请求的聊天流。预算 0 时设置处显示"已关闭"，舞台不出现咖啡机偶遇。Bot 预算耗尽进入 `off_duty`，出现"加班申请"卡（批准 / 保持下班），不自动继续。

## 6. 八种 GenUI 卡

渲染器 `GenUiRenderer`：Zod 白名单 + `@pa/ui-kit`，未知类型渲染折叠安全卡（标题"未识别的卡片"，不展开原始内容）。

| 卡 | 关键字段 | 状态 |
| --- | --- | --- |
| decision_matrix | 选项[{标题、利、弊、估计花费}]、推荐 | pending / ruled / expired |
| quest_plan | 步骤[{标题、依赖、认领人}] | draft / claimed / on_board |
| param_form | 字段[{名、类型、约束}]、预填 | editing / submitted / invalid |
| diff_proposal | hunk 列表、来源成员 | proposed / partially_applied / applied / rejected |
| budget_receipt | 估计、已核实已付、待定 | 待定或未知显示"未知"，**绝不显示 0** |
| standup_digest | 昨日 / 进行中 / 阻塞 | 只读 |
| ecosystem_artifact | 来源（Pinax / DriveBridge / Eikona / Scaena）、只读预览 | `locked` 时只给 `redacted_preview` |
| preference_nudge | 检测到的偏好、建议规则 | proposed / saved / dismissed |

通用规则：每卡有标题、状态文字（不只靠颜色）、可聚焦主动作；写类动作（外部写入）走 Tier 2 审批预览；卡片内文本一律作为文本节点渲染，不使用 `dangerouslySetInnerHTML`。

## 7. 双光标画布

升级 OfficeCanvasPanel，三视图：

- **coedit**：文档 + 成员光标（人与 Bot 双光标，带名字标签）。
- **diff**：块级 Myers/LCS 差异（纯函数，位于 `@pa/client-core`），hunk 以幽灵差异叠加。
- **source**：源码视图，只读渲染。

隔离预览 iframe 使用 `sandbox="allow-scripts"`，绝不加 `allow-same-origin`。

流程：选区 → `⌘K` 浮动命令，`@成员` 选择改写 / 检查 / 制表 → `POST proposals` → 有序 `CanvasDiffHunk[]`。键位：`]` 下一 hunk、`[` 上一 hunk、`A` 接受、`X` 拒绝（可填原因，用于口味捕获）。每次决策带 `If-Match`；409 提示"文档已变化"并重新拉取，不静默合并。修订滚动条（Revision Scrubber）可拖到历史版本只读查看。拒绝带原因后出现 `preference_nudge`。对 Pinax / DriveBridge / 飞书的外部写回需 Tier 2 `payload_digest` 审批，未批准按钮禁用并说明。

`locked` 时画布文本显示 `redacted_preview`，命令框禁用。

## 8. `#/quests`

三视图（分段控件）：看板（复用 KanbanBoard）、DAG（依赖图，键盘可聚焦节点）、时间盒（按日/周的时间块）。每个任务有 `accountable_ref`（固定为"我"）和协作者。Goal 完成需要 CompletionEvidence：界面上"标记完成"按钮打开证据表单，未附证据不可提交。

授权租约条（lease bar）：顶栏下方一条细栏，显示"会话授权：剩余 n 次 · 到 hh:mm"，右侧"全部终止"按钮（`leases/kill`，需确认）。到期或次数用尽自动隐藏，已终止后后续操作回到逐次审批。

## 9. `#/market`

标签页：人才 / 组织包 / 应用与衣橱，链接 `?tab=talents|packs|apps`。

- 人才：≥18 个内置蓝图卡片，"导入"（选 JSON）与"导出"。
- 组织包：4 个旗舰包（一人独立软件公司 5 个 Bot、AI 漫剧连载工作室 6 个、全能温馨数字家庭 5 个、投研与知识探索小镇 5 个）。
- 应用与衣橱：既有 PromptAppsPage + 配饰预设。
- 所有包为声明式清单 + SHA-256 摘要，客户端展示摘要前 12 位并在 `title` 放完整值；导入失败（400 `invalid_argument`）显示字段级原因，不安装。缺失的本地连接器 / MCP 列在「能力就绪清单」。

沙盒面试抽屉（Tryout Drawer）：右侧抽屉，一轮面试，预览风格、骨骼动画与工具计划，标注"零写权限"。"发 offer"选择目标空间与日预算后调用 `install`（带 Idempotency-Key，重复点击复用同键）。

## 10. 晨报、昨日小记、口味中心

- 每日首次打开显示空间晨报卡（批量派发入口）；EOD 为「昨日小记」，归档到档案架。
- 口味中心：规则列表透明可编辑（来源、触发次数、启用开关、删除），可提议升级为 Pinax 长期记忆（提议需 Tier 2）。规则文本中疑似密钥被剥离。
- 「提取为应用」：成功 Run 或群聊上的菜单项调用 `playbooks/extract`，生成 PromptApp 草稿供审阅。

## 11. 桌面胶囊与移动端

- 桌面胶囊（MyGo，360×64，常驻或热键唤出）：活跃头像、Needs You 计数、就地批准最紧急项、截图（`pa-local://capture/<id>`）后可投递到群或创建任务。锁屏 423 时头像与摘要全部 redacted，截图入口禁用。
- 移动 390：空间切换（底部抽屉）、裁决卡、晨报；舞台为 strip；私语栏全屏；无页面级横向溢出。

## 12. 响应式规则

| 宽度 | 规则 |
| --- | --- |
| 1440 | 舞台 split 220px；群聊右侧可开私语栏；看板四列 |
| 1280 | split 保留；私语栏与详情栏二选一，不并排；市场卡 3 列 |
| 1024 | 舞台默认 strip，可手动 split；侧栏收窄为图标 |
| 390 | strip 横滚；所有抽屉全屏；表格改卡片列表；触控目标 ≥44px |

四个宽度的明暗两套主题都不允许页面级横向溢出，axe 零 serious/critical。

## 13. 例外矩阵

| 状态 | 舞台 | 群聊/卡片 | 画布 | 胶囊 | 动作 |
| --- | --- | --- | --- | --- | --- |
| locked | 气泡"工作中 · 已保护" | 摘要 `redacted_preview` | 文本 redacted，命令禁用 | redacted，截图 423 | 仅 `lockScreenSafe` 动作 |
| unknown / reconcile_required | 角色入对账湾 | 卡片显示"结果未知" | hunk 决策禁用 | 只显示"对账" | 只有单步「对账」；`confirmed_not_applied` 后才可原幂等身份重提 |
| 控制面不可达 | 阻断态 | 写入口禁用 | 只读 | 离线 | 无 mock 回退 |
| 能力未声明 | 入口隐藏 | 旧样式 | 旧画布 | 旧胶囊 | 无 |
| 预算未知 | — | `budget_receipt` 显示"未知" | — | — | 不显示 0 |

## 14. 键盘与 ARIA 契约

- 全局：`⌘K` 命令；`/` 在输入框触发仪式；`?` 帮助面板列出本页键位（新增"舞台""画布"组）。
- 舞台：Tab 顺序按区域；角色 `button` 的 `aria-label` 为"姓名，状态"；区域 `role="group"`。
- 空间切换：`aria-haspopup="menu"`、`aria-expanded`；方向键移动，`Esc` 关闭并回焦。
- 抽屉与对话框：焦点圈定，`Esc` 关闭，回焦触发者。
- 熔断横幅：`role="status"`（不抢焦点）；裁决卡单选组 `role="radiogroup"` 带标签。
- 画布 hunk：`aria-current="true"` 标当前，决策后在 live 区播报"已接受第 n 处"。
- 状态不只靠颜色：每种状态有文字或形状。

## 15. 视觉黑名单

- 不用橙色作强调色（琥珀只作"对账"警示灯，走语义变量 `warning`）。
- 不写裸 CSS 选择器；不写十六进制颜色；`scripts/check-ui-selectors.mjs` 必须为 0。
- 选中项不画彩色竖条，用 `bg-selected` 底色。
- 不做游戏场景首页取代 `#/dispatch`；舞台是伴随，不是入口。
- 不用 CopilotKit、Monaco、TipTap、Yjs、TanStack、Redux、dnd-kit。
- 不把 `unknown` 渲染成 0 或"已完成"。

## 16. 验收

`bun run typecheck`、`lint`、`test:unit`、`build`、`test:e2e`；`node scripts/check-ui-selectors.mjs`；1440/1280/1024/390 × 明暗的 axe；桌面 `CGO_ENABLED=0 go test ./...`；不使用 `-race`。联调证据放 `temp/integration-test-runs/<run-id>/` 的六个文件，内容脱敏。
