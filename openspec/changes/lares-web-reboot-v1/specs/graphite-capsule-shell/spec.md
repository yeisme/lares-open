## ADDED Requirements

### Requirement: Graphite 工程工作室视觉令牌约束
`apps/web/src/` SHALL 默认启用 Dark Graphite 主题并提供完整对等的 Light 主题，所有颜色与阴影 MUST 来自 `@pa/tokens` 语义类，禁止手写 Hex 颜色与裸 CSS 选择器。`#0A84FF`（`bgBrand`）SHALL 为唯一强调色，所有状态 MUST 同时具备形状、文字与语义色。

#### Scenario: 零裸选择器与零硬编码 Hex 门禁
- **WHEN** 运行 `node scripts/check-ui-selectors.mjs`
- **THEN** 退出码为 0，报告 0 裸选择器与 0 硬编码 Hex

### Requirement: 三视口悬浮胶囊与 TwoSlotStage 几何
在 `>= 1100px` 桌面视口（以 `1440×900` 验收）下，`capsule-drag-bar` 高度 SHALL 为 `32px` 且完全为空；`capsule-left` 与 `capsule-right` 高度 SHALL 为 `40px`、顶边 `top = 0` 且水平不重叠；`two-slot-stage` SHALL 自 `y = 40px` 起始，最多同时挂载一个 `360px` `context-drawer`。在 `< 1100px`（`1024×768`）下，右胶囊 SHALL 收折为单个工具按钮且抽屉改为浮层。在 `390×844` 手机视口下，MUST 不渲染拖拽条与桌面胶囊，SHALL 渲染 `48px` 顶部上下文栏、`4+1` 底部导航栏（`inbox / bots / agents / assets / nodes`）与 Bottom Sheet。

#### Scenario: 1440×900 胶囊与主画布几何
- **WHEN** 在 `1440×900` 视口打开桌面路由
- **THEN** `capsule-drag-bar` 高度为 `32px ± 1px` 且无任何子文本或交互控件
- **AND** `capsule-left` 与 `capsule-right` 高度为 `40px ± 1px`、顶边为 `0` 且不相交
- **AND** `two-slot-stage` 顶部起于 `y = 40px`，零横向滚动溢出

#### Scenario: 390×844 移动端单手布局
- **WHEN** 在 `390×844` 视口打开任意页面
- **THEN** 不存在 `capsule-drag-bar`、`capsule-left` 或 `capsule-right`
- **AND** `mobile-dock` 含 `inbox`、`bots`、`agents`、`assets`、`nodes` 五个至少 `44px` 触控目标
- **AND** 页面无横向溢出

### Requirement: 导航与工具严格零重复边界
左胶囊 SHALL 固定承载 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`、`shell-mode-switch` 与同步状态点；右胶囊 SHALL 唯一承载 `tool-herdr`、`tool-swarm`、`tool-quota`、`tool-machines`、`tool-ide`、`tool-git`、`tool-studio`、`tool-media` 八个工具入口，页面内部 MUST 不出现重复工具栏。

#### Scenario: 整页工具入口唯一性
- **WHEN** 统计整页 `[data-testid^="tool-"]` 元素
- **THEN** 恰好为 8 个互不重复的工具入口且全部归属右胶囊（或窄屏工具弹出表）
