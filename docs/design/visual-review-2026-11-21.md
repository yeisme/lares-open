status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Lares Web 视觉审查

审查日期：2026-11-21  运行地址：`http://127.0.0.1:4238`  模式：`?mode=mock`

本审查以真实浏览器截图为证据。截图目录为 [`visual-review-2026-11-21`](./visual-review-2026-11-21/)。审查只写 `docs/design`，没有修改 `apps/web`、`packages`、`server` 或 `node` 源码。

## 三行结论

我认为这活是：在真实浏览器中逐屏检查今天、Bots、Teams、工坊和设置的层级、密度、数据表达、主题和浮层，不凭静态代码猜视觉结果。

我确认的现状事实：1440 与 390 两种视口均能进入五个路由，深色与浅色通过 `pa.ui.prefs.v1.theme` 初始化均能渲染。团队管理抽屉通过 `data-testid="team-pane-toggle"` 打开，加载后显示成员、编排、队列、可视化和成果标签。工坊在两种主题下仍显示「尚无记录」的真实空数据状态。

我打算这么做：先保存五页双视口双主题截图，再单独打开 Teams 管理抽屉和手机端更多菜单，按冻结的 macOS 灰阶/单蓝强调、数据图表、对比表达、浮层与响应式规则逐屏记录，最后把可复现功能缺陷和优先级交给实施方。

## 判据

- **A1 现代 macOS**：Apple 灰阶分层、发丝线分隔、单一强调色 `#0A84FF`、Xcode 语法配色。每个页面只走一套方向。
- **A2 数据必须有数据表达**：钱类和数据界面需要真实图表与成体系图标。只有数字、空白和发丝线不算完成。
- **A3 对比要可读**：至少有差距、徽章或色阶，不能只给平淡柱状图。
- **A4 禁用项**：不使用 emoji 渐变、3D 霓虹、人物立绘。玻璃只用于浮层，正文和代码块保持不透明。
- **A5 响应式**：390px 不横向溢出，主问题仍能沿 L1 → L2 → L3 读完。抽屉、菜单和底部导航不能遮住主要操作。
- **A6 状态语义**：未知只显示对账，不推导为成功或失败。数据为空显示空态，不能写成 0。

## 逐屏问题清单

### 今天 `/dispatch`

证据：[`dispatch-1440-dark.png`](./visual-review-2026-11-21/dispatch-1440-dark.png)、[`dispatch-1440-light.png`](./visual-review-2026-11-21/dispatch-1440-light.png)、[`dispatch-390-dark.png`](./visual-review-2026-11-21/dispatch-390-dark.png)、[`dispatch-390-light.png`](./visual-review-2026-11-21/dispatch-390-light.png)、[`dispatch-390-dark-overflow.png`](./visual-review-2026-11-21/dispatch-390-dark-overflow.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 的今日态势有四个 KPI、逐时结束图和 Bot 负载条，主数据层级清楚，但「近 24 小时没有结束的运行」时图表主体只有空白网格和一条基线。 | A2、A3 | P2 | 在无结束事件时保留坐标轴和空态说明，同时给出最近观测窗口、当前在跑数量和可能卡住数量的时间点标记。不要绘制假柱或假趋势。 |
| 右栏「待派发」每行同时放 Bot 下拉和「开工」，在高密度下主动作仍可辨认，但同一行有两个连续胶囊控件，视觉权重接近。 | A1、A5 | P2 | 保留「开工」为唯一实心/主操作，将 Bot 选择改为更轻的选择字段，窄屏时把选择与动作拆成上下两行。 |
| 390 宽保留「今天 / Bots / 工作 / 资料 / 更多」底栏，主内容没有横向溢出。顶栏只保留连接、通知和更多，符合窄屏裁剪。 | A5 | — | 保留当前结构。仅给更多菜单中的「浅色主题、锁屏、提示音、专注模式、键位帮助、命令面板」增加分组间距和当前状态摘要，避免连续六行同权重。 |
| 「更多」菜单覆盖今日内容上方，菜单本身可读，但没有遮罩层语义，点击菜单外区域的回收反馈需要依赖 Radix 默认行为。 | A4、A5 | P3 | 在移动端菜单增加轻微背景遮罩或明确的浮层阴影边界，保持正文不透明。 |

### Bots `/bots`

证据：[`bots-1440-dark.png`](./visual-review-2026-11-21/bots-1440-dark.png)、[`bots-1440-light.png`](./visual-review-2026-11-21/bots-1440-light.png)、[`bots-390-dark.png`](./visual-review-2026-11-21/bots-390-dark.png)、[`bots-390-light.png`](./visual-review-2026-11-21/bots-390-light.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 三栏中的左侧 Bot 列表和右侧 Agent 工作区都使用状态、徽章、统计卡。视觉语言统一，右侧折线图提供了真实趋势，不是纯数字排布。 | A1、A2、A3 | — | 保留。 |
| 390 只呈现 Bot 列表，行内容包含名称、日期、状态、来源和截断摘要，垂直密度高，连续滚动时很难定位「需要你」与「进行中」分组边界。 | A5 | P1 | 在组标题固定显示组内数量与当前筛选，给组标题增加可折叠状态和键盘/触摸命中区。保留当前状态徽章，不改成只靠颜色。 |
| 移动列表中大量行使用相同的机器人图标和相近灰阶，成员身份差异主要靠文字。 | A1、A3 | P2 | 保留统一图标体系，增加轻量身份色环或执行器短标签，限制在身份表达，不把身份色当状态色。 |
| 浅色主题下主 Bot 卡的蓝色选中描边清楚，按钮和输入框保持不透明，未见渐变或人物立绘。 | A1、A4 | — | 保留。 |

### Teams `/teams`

证据：[`teams-1440-dark.png`](./visual-review-2026-11-21/teams-1440-dark.png)、[`teams-1440-light.png`](./visual-review-2026-11-21/teams-1440-light.png)、[`teams-390-dark.png`](./visual-review-2026-11-21/teams-390-dark.png)、[`teams-390-light.png`](./visual-review-2026-11-21/teams-390-light.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 Teams 会话页把成员头像、团队目的、分派/短会/招人、对账卡、成员结果和 composer 放进一个主列，层级完整但空白高度较大，成员与结果之间的关系需要向下扫描。 | A1、A3 | P2 | 在团队目的卡下面增加一行摘要「活跃 Run / 等待人 / 最新成果」，把对账卡与成果沿同一时间线排列。没有成果时继续写明确空态。 |
| 390 Teams 会话保留四个成员、三个操作入口和对账卡，操作入口全部是同等灰阶的大卡片，主次不够明显。 | A1、A5 | P1 | 把「分派一件事」设为唯一主动作，其余「开个短会」「招人进群」降为描边/幽灵操作，并保留原有 tooltip 说明。 |
| 对账卡在移动端位于操作入口之后，状态文字「可能已失联 · 等待对账」与「单步对账」可读，没有错误地给出重试。 | A6 | — | 保留状态与动作语义。 |

### Teams 管理抽屉

证据：[`teams-drawer-loaded-1440-dark.png`](./visual-review-2026-11-21/teams-drawer-loaded-1440-dark.png)、[`teams-drawer-loaded-1440-light.png`](./visual-review-2026-11-21/teams-drawer-loaded-1440-light.png)、[`teams-drawer-loaded-390-dark.png`](./visual-review-2026-11-21/teams-drawer-loaded-390-dark.png)、[`teams-drawer-loaded-390-light.png`](./visual-review-2026-11-21/teams-drawer-loaded-390-light.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 抽屉以右侧浮层打开，正文保持不透明，成员列表和「组长」身份清晰，抽屉关闭、复制/全屏入口都有图标。 | A1、A4 | — | 保留浮层层级。 |
| 390 抽屉打开后占据几乎整个主卡宽度，底部 composer 仍露出，顶部只有标签栏和成员行，关闭按钮命中区可读。 | A5 | P2 | 移动端抽屉打开时将 composer 收成一行「返回会话」，避免同时显示两个输入上下文。抽屉内标签栏保持横向可滚动，并让当前标签有文字与底色双重状态。 |
| 管理抽屉的早期截图曾出现「正在载入团队管理…」空白等待，稳定等待后加载为成员列表。该状态会让用户误判抽屉未响应。 | A5 | P1 | 保留加载语义，但用成员骨架行或明确的「正在读取成员 4」进度替代大面积空白。补 e2e 断言打开后在超时内从 loading 进入 `team-inspector` 内容。 |

### 工坊 `/workbench`

证据：[`workbench-1440-dark.png`](./visual-review-2026-11-21/workbench-1440-dark.png)、[`workbench-1440-light.png`](./visual-review-2026-11-21/workbench-1440-light.png)、[`workbench-390-dark.png`](./visual-review-2026-11-21/workbench-390-dark.png)、[`workbench-390-light.png`](./visual-review-2026-11-21/workbench-390-light.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 工坊使用深空黑/蓝图线框，和主壳的 macOS 灰阶形成明确的「科幻向」子场景，但切换到浅色后仍保留同一线框结构，内容可读性依赖大量细线。 | A1、A4 | P2 | 保留工坊独立方向，不引入渐变。浅色模式提高线框与标签的对比，并对空态使用实体底色面，避免线框在白底消失。 |
| 1440 舞台在没有事件时仍有装置轮廓、尺寸标尺和「尚无记录」，这是诚实空态，但底部四个指标区只有短条和「尚无记录」，不形成可比较图表。 | A2、A3、A6 | P1 | 没有数据时保留装置静态结构，四个指标显示「尚无记录」并给出数据来源/更新时间占位。数据出现后使用同一时间尺度的液位、压力和事件点图，不画假值。 |
| 390 工坊把舞台压成单列，装置四个核心部件和数值标签仍可辨认，底部四格工具区高度固定，未见横向溢出。 | A5 | — | 保留当前容器查询布局。 |
| 工坊中间主画布和右侧会话/干预在 1440 形成三栏，右侧有空的目标/花名册区域。 | A2、A3 | P2 | 对空区域使用真实空态说明与下一步动作，例如「尚无回合记录 · 选择一个 Run 查看」，不要保留大块无语义留白。 |

### 设置 `/system`

证据：[`system-1440-dark.png`](./visual-review-2026-11-21/system-1440-dark.png)、[`system-1440-light.png`](./visual-review-2026-11-21/system-1440-light.png)、[`system-390-dark.png`](./visual-review-2026-11-21/system-390-dark.png)、[`system-390-light.png`](./visual-review-2026-11-21/system-390-light.png)

| 问题 | 判据 | 严重度 | 修法 |
| --- | --- | --- | --- |
| 1440 设置页的三栏职责明确，熔断开关、外发预检、模型与管家均为实体卡片，开关状态和数量可读。 | A1、A2 | — | 保留。 |
| 设置统计区显示「已熔断 0」「设备在线 0/0」，其中 0 是控制面明确返回的值，符合空值规则。 | A6 | — | 保留，不把未知改成 0。 |
| 390 默认只显示设置分类列表，用户点击「模型与管家」后才展开配置内容，移动端的信息架构是可用的。 | A5 | — | 保留。 |
| 浅色设置页输入框、开关和帮助栏均保持不透明，但右侧帮助在 390 被隐藏，用户只能依赖分类标题理解设置。 | A1、A5 | P3 | 可在分类标题下保留一行 12px 的当前状态摘要，不必恢复右栏。 |

## 最该先修的三个

1. **工坊空数据图表和空白区域（P1）**。这是主人明确要求的数据界面必须有真图表的直接冲突，且影响深浅主题、1440 主画布和 390 底部指标三处。修复可以只改投影空态与图表组件，不改变装置视觉。
2. **Teams 移动端主次动作（P1）**。390 是高频编队操作的关键视口，分派、短会、招人三个同权重卡片使用户无法快速判断首要动作。将分派保留为唯一主按钮，改动小且能直接减少误操作。
3. **团队管理抽屉加载态（P1）**。抽屉是团队闭环的关键入口，加载时的大面积空白容易被理解为失效，且该问题会在网络慢时复现。补骨架和加载完成断言能同时改善感知和回归保护。

## 功能缺陷

| 缺陷 | 复现 | 影响 | 交给实施方 |
| --- | --- | --- | --- |
| 主题按钮在 390 顶栏隐藏，只能从「更多」菜单切换主题。 | 390 打开 `/dispatch?mode=mock`，顶栏没有 `top-theme-toggle`，点击 `top-overflow` 后才看到「浅色主题」。 | 触摸用户需要额外一步，且主题入口在不同宽度位置不一致。 | 统一移动端主题入口位置，或给更多菜单中的主题项补当前主题状态。 |
| Teams 管理抽屉在打开初期显示 loading 文案和大面积空白，随后才显示 `team-inspector`。 | 390 打开 `/teams?mode=mock`，点击 `data-testid="team-pane-toggle"`，等待约 300ms 可见 loading，约 1s 后成员列表出现。 | 网络抖动时用户可能重复点击或离开。 | 增加骨架/进度，禁止重复打开，补等待完成的 e2e 断言。 |
| 当前工作树有与本次审查无关的并行改动。 | `git status --short` 显示 `apps/web/src/app-shell/mobile-tabs.ts`、`apps/web/tests/unit/mobile-tabs.test.ts`、`desktop/renderer/index.html`、`docker-compose.yml`。 | 审查提交不能宣称整个工作树干净。 | 实施方或对应 owner 单独收口，审查提交不触碰这些文件。 |

## 不值得改

- **顶部状态灯、通知铃、锁屏、主题、⌘K、更多的三组结构**。1440 层级稳定，390 已按规则隐藏非必要项，重排收益低于改动风险。
- **深色工坊的深空黑与电青蓝线框**。这是工坊明确的独立科幻方向，未见渐变、霓虹或装饰性人物元素。应只修空数据表达和浅色对比。
- **统一使用 lucide 图标和轻量胶囊**。图标体系在五个页面一致，没有发现 emoji 代替图标或混用图标库的证据。
- **设置页 1440 三栏布局**。分类、内容、说明的阅读顺序稳定，收紧空白的收益低于移动端主题入口和 Teams 抽屉加载态。
- **底部导航的四项加「更多」**。390 截图中没有横向溢出，且当前项有图标、文字和底部指示线，满足可发现性。

## 截图清单

| 文件 | 屏幕 | 视口 | 主题 | 备注 |
| --- | --- | --- | --- | --- |
| `dispatch-1440-dark.png` / `dispatch-1440-light.png` | 今天 | 1440×1000 | 深/浅 | 主页面 |
| `dispatch-390-dark.png` / `dispatch-390-light.png` | 今天 | 390×1000 | 深/浅 | 移动主页面 |
| `dispatch-390-dark-overflow.png` | 今天 | 390×1000 | 深色 | 更多菜单打开 |
| `bots-1440-dark.png` / `bots-1440-light.png` | Bots | 1440×1000 | 深/浅 | 三栏工作区 |
| `bots-390-dark.png` / `bots-390-light.png` | Bots | 390×1000 | 深/浅 | 移动列表 |
| `teams-1440-dark.png` / `teams-1440-light.png` | Teams | 1440×1000 | 深/浅 | 团队会话 |
| `teams-390-dark.png` / `teams-390-light.png` | Teams | 390×1000 | 深/浅 | 移动团队会话 |
| `teams-drawer-loaded-1440-dark.png` / `teams-drawer-loaded-1440-light.png` | Teams 管理抽屉 | 1440×1000 | 深/浅 | 成员、编排、队列标签已加载 |
| `teams-drawer-loaded-390-dark.png` / `teams-drawer-loaded-390-light.png` | Teams 管理抽屉 | 390×1000 | 深/浅 | 浮层抽屉 |
| `workbench-1440-dark.png` / `workbench-1440-light.png` | 工坊 | 1440×1000 | 深/浅 | 装置舞台与三栏 |
| `workbench-390-dark.png` / `workbench-390-light.png` | 工坊 | 390×1000 | 深/浅 | 压缩舞台 |
| `system-1440-dark.png` / `system-1440-light.png` | 设置 | 1440×1000 | 深/浅 | 三栏设置 |
| `system-390-dark.png` / `system-390-light.png` | 设置 | 390×1000 | 深/浅 | 移动分类列表 |

## 审查基线与验证

- 审查前 HEAD：`7eb917d feat(T-lares-beautify-freehand): give 今天 a real-data pulse card …`
- 审查前 `bun run --cwd apps/web test:unit`：失败 5 项，集中在 `bots-inbox-view.test.tsx`、`bots-teams-group.test.tsx`、`capability-gating.test.tsx`、`bots.test.tsx`。这些失败来自当前并行实现/路由测试状态，本轮没有改源码。
- 审查前 `bun run --cwd apps/web build`：退出码 0，Vite 完成构建。
- 截图使用独立 Playwright browser context，每个路由单独打开，主题通过 `pa.ui.prefs.v1.theme` 初始化。深色上下文 `html.class="dark"`，浅色上下文 `html.class=""`。
- Teams 抽屉通过 `data-testid="team-pane-toggle"` 打开，等待后 `data-testid="team-inspector"` 可见。

## Claude 与 Codex 的独立视角对照

本报告是 Codex 的独立审查记录。当前仓库没有可核对的 Claude 视觉审查报告或截图，因此无法声称两者已有一致结论。对照必须保留为待补证据，不能用同一份截图推断 Claude 的判断。

## 修复记录

本任务为只读视觉审查，允许写域只有 `docs/design` 与截图，因此没有修改以下源码发现。每一项都已完成真实浏览器复现和根因定位，修复动作交给实施方。

| # | 发现 | 严重度 | 复现方式 | 修复 sha | 验证输出 | 不修的原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 工坊无事件时图表主体为空白，底部指标没有可比较的数据表达 | P1 | 打开 `/workbench?mode=mock`，查看 `workbench-1440-dark.png` 与 `workbench-390-dark.png` | — | 已通过截图确认 | 本任务禁止修改工坊组件与数据投影源码，只能记录修法 |
| 2 | Teams 移动端「分派一件事 / 开个短会 / 招人进群」三个入口同权重 | P1 | 打开 `/teams?mode=mock`，查看 `teams-390-dark.png` | — | 已通过截图确认 | 本任务禁止修改 Teams 页面源码 |
| 3 | Teams 管理抽屉打开初期显示 loading 和大面积空白 | P1 | 点击 `data-testid=team-pane-toggle`，约 300ms 查看 loading，约 1s 后查看 `team-inspector` | — | Playwright 输出 `team-inspector` count=1，等待后成员列表可见 | 本任务禁止修改抽屉组件，只能提出骨架/进度修法 |
| 4 | 390 顶栏隐藏主题按钮，主题入口移到「更多」菜单 | P2 | 390 打开 `/dispatch?mode=mock`，可见按钮无 `top-theme-toggle`，点击 `top-overflow` 后出现「浅色主题」 | — | Playwright 真实 DOM 与 `dispatch-390-dark-overflow.png` | 本任务禁止修改顶栏响应式源码 |

测试前后对比：修复前 `bun run --cwd apps/web test:unit` 为 5 failed，修复后没有代码变更，因此仍为 5 failed。`bun run --cwd apps/web build` 修复前后均退出码 0。
