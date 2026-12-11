# side-pane Specification

## Purpose
Define the behavioral contract and invariants for side pane in Lares, covering 右侧边栏叠在当前页上; 边栏头部与尺寸; 与页面自有面板的关系.
## Requirements
### Requirement: 右侧边栏叠在当前页上
外壳 MUST 提供唯一的右侧边栏，内容由地址参数 `side=<kind>:<ref>` 决定（kind 为 `run`、`todo`、`asset`），并 MUST 保留当前页自己的参数。打开边栏 MUST 新增一条历史，已开着时换内容 MUST 替换当前历史；浏览器后退、关闭按钮与 Esc MUST 关闭边栏并留在原页。

#### Scenario: 从调度台看回放
- **WHEN** 用户在调度台点一条运行中的行
- **THEN** 回放在右侧边栏打开，主区仍是调度台，地址为 `#/dispatch?side=run:<ref>`

#### Scenario: 后退
- **WHEN** 边栏是本页打开的，用户按浏览器后退
- **THEN** 边栏关闭，页面仍停在调度台

### Requirement: 边栏头部与尺寸
边栏头部 MUST 统一提供复制链接、全屏打开（有完整页时）与关闭。宽屏时边栏 MUST 是可拖动宽度的一列（320–640px），宽度作为 UI 偏好保存；窄于 1180px 时 MUST 变成右侧覆盖层且不造成横向溢出。边栏 MUST 位于顶栏与横幅下方、只与主区分宽度；开关边栏 MUST NOT 改变顶栏的位置与宽度。

#### Scenario: 顶栏不动
- **WHEN** 用户在 1440 宽打开或关闭边栏
- **THEN** 顶栏的位置与宽度保持不变，边栏的上沿在顶栏下方

#### Scenario: 全屏打开
- **WHEN** 用户在回放边栏点「全屏打开」
- **THEN** 进入 `#/runs/<ref>` 完整回放页，边栏消失

### Requirement: 与页面自有面板的关系
页面自己的右侧面板（Bot 检查器）MUST 住进同一个外壳边栏：同一外框、头部（`PaneChrome`）、宽度偏好与拖动把手，而不是页面里另起一列。`?side=` 内容打开时 MUST 在同一位置替换显示，页面面板保持挂载但隐藏；边栏关闭后页面面板 MUST 恢复。

#### Scenario: Bot 页看回放
- **WHEN** 用户在会话页打开某次运行的回放
- **THEN** 检查器列收起、边栏占右侧；关闭边栏后检查器回来

