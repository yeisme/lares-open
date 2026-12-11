## ADDED Requirements

### Requirement: 悬浮胶囊壳层几何
桌面壳层 SHALL 渲染高 32px 的空拖拽条 `capsule-drag-bar`，且 MUST 不在其中放置按钮、输入或文本。`capsule-left` 与 `capsule-right` 高度 SHALL 为 40px 并钉在窗口顶缘（`top = 0`），两者 MUST 在水平方向不重叠；主画布 SHALL 自 `y = 40` 起由 Two-Slot Fixed Stage 承载。

#### Scenario: 1440px 视口下的胶囊几何
- **WHEN** 以 1440×900 视口打开任意桌面路由
- **THEN** `capsule-drag-bar` 高度为 32px（容差 1px）
- **AND** `capsule-left` 与 `capsule-right` 高度均为 40px（容差 1px）且顶边位于窗口顶缘
- **AND** 左胶囊右边缘不越过右胶囊左边缘

### Requirement: 左胶囊承载 5+1 导航与模式切换
左胶囊 SHALL 按 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system` 的顺序承载 5+1 导航，并保持 `aria-current` 语义。左胶囊 SHALL 提供 `shell-mode-switch`，其选项为 `shell-mode-bots` 与 `shell-mode-herdr`。原 `tree-*` 嵌套分支 MUST 收敛为点击所属 `nav-*` 项后弹出的目录浮层，不再常驻占宽。

#### Scenario: 顶层导航顺序保持不变
- **WHEN** 用户在桌面路由读取左胶囊内可见的 `nav-*` 标识
- **THEN** 标识顺序为 `nav-inbox`、`nav-bots`、`nav-agents`、`nav-connectors`、`nav-assets`、`nav-system`
- **AND** 当前路由所属的导航项带 `aria-current="page"`

#### Scenario: 从目录浮层进入编队
- **WHEN** 用户点击 `nav-bots` 并在弹出的目录浮层中选择编队成员
- **THEN** 同一壳层打开该成员的工作区，收件箱仍为第一导航项，页面不出现常驻 256px 侧栏

### Requirement: 右胶囊是 8 个工作区工具的唯一真源
右胶囊 SHALL 恰好渲染 `tool-herdr`、`tool-swarm`、`tool-quota`、`tool-machines`、`tool-ide`、`tool-git`、`tool-studio`、`tool-media` 八个工具入口，每个标识在文档中 MUST 恰好出现一次。工具目的地 SHALL 使用增量路由 `/studio/:tool`。任何工具 MUST 不同时出现在左胶囊、拖拽条、页内标签条或上下文抽屉中。

#### Scenario: 零重复标签页
- **WHEN** 用户统计整页文档中 `data-testid^="tool-"` 的元素
- **THEN** 恰好得到 8 个互不重复的标识
- **AND** 其中不包含任何 `nav-*` 标识

#### Scenario: 从右胶囊打开工具
- **WHEN** 用户点击 `tool-git`
- **THEN** 主画布切换到 `git-workbench`，左胶囊的导航状态不变，URL 含 `/studio/git`

### Requirement: 响应式与移动端降级
视口宽度 `>= 1100px` 时 SHALL 同时显示左右胶囊；`< 1100px` 时右胶囊 SHALL 收折为单个"工具"按钮并以弹出表承载 8 个工具；390px 移动端 SHALL 保留 4+1 底栏与目录抽屉且 MUST 不渲染拖拽条。桌面宿主 `desktop/capsule.go` 默认路由 SHALL 保持 `"/inbox"`。

#### Scenario: 窄桌面收折右胶囊
- **WHEN** 以 1024px 宽度打开桌面路由
- **THEN** 右胶囊收折为一个工具按钮，点击后弹出包含 8 个 `tool-*` 的工具表
- **AND** 左胶囊仍可见且顺序不变

### Requirement: Alma-Herdr 模式以转录呈现会话
Alma-Herdr 模式 SHALL 以 `herdr-transcript` 呈现会话，每个步骤对应一个默认折叠的 `herdr-step`，展开后显示 `label`、`detail` 与 `elapsed_ms`。交互式提示 SHALL 渲染为 `cli-prompt`，其选项按顺序绑定 `1`、`2`、`3` 键，`Escape` SHALL 等价于关闭提示，回答 MUST 以 `prompt_id` 幂等回传。

#### Scenario: 一键回答 CLI 提示
- **WHEN** 会话出现含 3 个选项的 `cli-prompt`，用户按下 `2`
- **THEN** 第二个选项被提交，提示卡片消失，对应 `herdr-step` 记录该回答
- **AND** 再次送达同一 `prompt_id` 不产生第二条回答

#### Scenario: 步骤折叠与展开
- **WHEN** 用户点击某个 `herdr-step` 的折叠头
- **THEN** 该步骤展开显示 `detail` 与耗时，其余步骤保持折叠

### Requirement: 真实终端仅在翻转后懒加载
页面 MUST 在用户点击 `terminal-flip` 之前不加载终端模块。点击后 SHALL 懒加载 `pages/fleet/TerminalView`（`fleet-terminal-view`）并提供栅格回退，严格遵守 AGENTS.md #2 的定向豁免。

#### Scenario: 未翻转时不请求终端分块
- **WHEN** 用户打开一个 Alma-Herdr 会话但不点击 `terminal-flip`
- **THEN** 网络日志中不含 xterm 相关分块，页面不存在 `fleet-terminal-view`

#### Scenario: 翻转后进入真实终端
- **WHEN** 用户点击 `terminal-flip`
- **THEN** `fleet-terminal-view` 挂载并接入 PTY 透传，再次点击可回到转录视图
