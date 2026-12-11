status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# 设计令牌 · v4 深色蓝图色板

v4 蓝图（`temp/atelier-proto/build/v4/index.html`）的身份色板正式落进令牌体系。唯一合法来源：

- `apps/web/src/styles/tailwind.css`：`:root`（浅色）与 `.dark`（深色）各一组 `--bg-*` 变量，`@theme inline` 映射为 `--color-*`，即 Tailwind 类 `bg-accent` / `fill-liquid` / `stroke-agent-3` 等。
- `packages/tokens/src/colors.ts`：`light` / `dark` 严格同名镜像（`--bg-agent-1` → `bgAgent1`，去掉 `--`，连字符转 camelCase）。
- `apps/web/tests/unit/tokens.test.ts` 严格比对两边，并要求 `docs/client/design-system.md` 列出每个浅色值；新增令牌必须四处（CSS 两块、colors.ts 两块、design-system.md）同一次提交。

## 色板

对比度为 WCAG 2.x 相对亮度实测值。浅色对 `--bg-background` `#fafafa`；深色对 `--bg-background` `#141517` / 蓝图底 `--bg-wb-ground` `#0a0c0f`。

| CSS 变量 | colors.ts | 浅色 | 对比 #fafafa | 深色 | 对比 #141517 / #0a0c0f | 用途 |
|---|---|---|---|---|---|---|
| `--bg-border` | `bgBorder` | `#e4e4e7` | 1.15:1 | `#2d2f36` | 1.15:1 / 1.25:1 | 发丝线 / 分层边界 |
| `--bg-accent` | `bgAccent` | `#0a84ff` | 3.49:1 | `#0a84ff` | 4.77:1 / 5.37:1 | 正在发生 / 选中 / 焦点 |
| `--bg-liquid` | `bgLiquid` | `#3a87a8` | 3.86:1 | `#4c9cbf` | 5.65:1 / 6.35:1 | 装置液体主色 |
| `--bg-liquid-deep` | `bgLiquidDeep` | `#1f5e7a` | 6.84:1 | `#1f5e7a` | 2.44:1 / 2.74:1 | 液体暗层 / 液面下沉层 |
| `--bg-agent-1` | `bgAgent1` | `#60768c` | 4.50:1 | `#8fa0b2` | 6.50:1 / 7.31:1 | L0 身份 · 石板灰 |
| `--bg-agent-2` | `bgAgent2` | `#2675be` | 4.60:1 | `#3f8fd8` | 5.08:1 / 5.72:1 | L1 身份 · 钴蓝 |
| `--bg-agent-3` | `bgAgent3` | `#2d7c8b` | 4.61:1 | `#58b7c9` | 7.49:1 / 8.42:1 | L2 身份 · 湖青 |
| `--bg-agent-4` | `bgAgent4` | `#566fc3` | 4.51:1 | `#7c8fd0` | 5.55:1 / 6.24:1 | L3 身份 · 靛蓝 |
| `--bg-agent-5` | `bgAgent5` | `#457e61` | 4.56:1 | `#5fa782` | 6.08:1 / 6.84:1 | L4 身份 · 苔绿 |
| `--bg-agent-6` | `bgAgent6` | `#6d793e` | 4.52:1 | `#9fae62` | 7.21:1 / 8.12:1 | L5 身份 · 橄榄 |
| `--bg-agent-7` | `bgAgent7` | `#9a6939` | 4.52:1 | `#c08a55` | 5.81:1 / 6.53:1 | L6 身份 · 赭 |
| `--bg-agent-8` | `bgAgent8` | `#9a617f` | 4.58:1 | `#a8748f` | 4.61:1 / 5.18:1 | L7 身份 · 藕紫 |

- 深色 `agent-1..8` 原样取 v4 spec 的 L0–L7；浅色是同色相（HSL 色相/饱和度不变）只压暗亮度，直到对 `#fafafa` ≥ 4.5:1（正文 AA），因此也满足身份色块 ≥ 3:1。
- `accent` 两套主题同值 `#0a84ff`：对 `#fafafa` 为 3.49:1，只满足非文字/大字号（≥ 3:1）；浅色下小字号正文不要用 accent 着色，改用描边、底线或色块表达选中。
- 浅色 `liquid` 压暗到 ≥ 3:1（图形对比）；`liquid-deep` 两主题同值。

## 使用规则

**accent（`--bg-accent`）**
- 只给「正在发生」或「被选中」：运行中的 pane / 工作中的管线、当前镜头 tab、焦点卡、最新一条产物、实时游标（LIVE / playhead）。
- 一屏内 accent 是唯一强调色；同时亮起的 accent 元素应当可数。
- 禁止：装饰、静态标题、品牌色块、图例底色、hover 以外的常驻高亮、表达「错误/告警」（那是状态语义，走 `--bg-destructive` 等）。

**agent-N（`--bg-agent-1..8`）**
- 只表达身份：第 N 路 agent / pane 的编号铭牌、泳道、织机经线、节拍行、花名册色块。编号 `L0..L7` ↔ `agent-1..8` 一一对应，超过 8 路取模复用。
- 同一个 agent 在所有视图里必须是同一个色相（舞台、花名册、遥测引用同一索引）。
- 禁止：用 agent-N 表达状态（工作中/阻塞/离线）、优先级、成功失败；禁止拿 agent-N 当 accent 或背景大面积铺色（铭牌填充 ≤ 15% 透明度、描边 ≤ 60%）。

**liquid / liquid-deep**
- 只用于装置（蒸馏柱、球室、接收瓶）的液体平涂，液位必须由投影数据推出；没有数据时容器保持空，不画假液面。
- 禁止：渐变、发光、粒子；禁止当作信息色或文字色。

**通用禁止**
- `apps/web/src` 除 `styles/tailwind.css` 外不得出现 hex（`scripts/check-ui-selectors.mjs` 会拦）；组件里只用 Tailwind 令牌类或 `var(--bg-*)`。
- 不引入橙色强调、不使用渐变；新增色相必须先进本表再进代码。
