## ADDED Requirements

### Requirement: 悬浮球 SHALL 可拖拽、吸附并记住位置

Agent 悬浮球 SHALL 支持指针拖拽：指针移动超过 4px 才判定为拖拽（否则视为点击），松手后 MUST 吸附到最近的视口边并避开顶栏、小屏底部导航与页面输入框的包围盒；位置 MUST 以 `{ x, y, edge }` 写入 `prefs.agentBubble` 并在刷新后恢复。旧数据只有 `corner` 时 SHALL 由 `corner` 推导出等价位置。

#### Scenario: 拖到左侧

- **WHEN** 用户把球从右下拖到屏幕左半边中部松手
- **THEN** 球 SHALL 吸附到左边，刷新后仍在左边同一高度

#### Scenario: 点击不被吞

- **WHEN** 指针按下后移动不足 4px 即松开
- **THEN** SHALL 视为点击并展开输入条

#### Scenario: 视口变小

- **WHEN** 窗口从 1440 缩到 390
- **THEN** 球 SHALL 被夹回安全区内，不溢出视口

#### Scenario: 降级——旧偏好

- **WHEN** `prefs.agentBubble` 只有 `corner: 'tl'`
- **THEN** 球 SHALL 出现在左上安全区，首次拖拽后写入新字段

### Requirement: 悬浮球 SHALL 可用键盘移动与召回

球获得焦点时，方向键 SHALL 每次移动 16px（按住 Shift 时 64px），`Enter` / `Space` SHALL 展开；全局 `⌘⇧J` / `Ctrl⇧J` MUST 把球召回到默认位置（右下）并聚焦，`⌘J` 保持「打开输入条」原义。输入框与对话框内 MUST 不抢键。

#### Scenario: 召回

- **WHEN** 球被拖到边角难以找到，用户按 `⌘⇧J`
- **THEN** 球 SHALL 回到右下默认位置并获得焦点，位置写回偏好

#### Scenario: 读屏

- **WHEN** 读屏用户聚焦球
- **THEN** 可访问名 SHALL 包含「可用方向键移动，⌘⇧J 召回」

### Requirement: 浮层 SHALL 遵守层级与动效纪律

浮层层级 SHALL 固定为：页面 < 侧栏 < 悬浮球 / 浮窗托盘 < 弹出菜单 < 对话框 < 通知。所有浮层动效 MUST 只做进入动画且时长不超过 200ms，`prefers-reduced-motion: reduce` 时 MUST 直接显示；退出 MUST 不做动画。

#### Scenario: 对话框盖住悬浮球

- **WHEN** 打开任一对话框
- **THEN** 悬浮球 SHALL 在对话框之下，且不可被 Tab 聚焦

#### Scenario: 减少动效

- **WHEN** 系统开启减少动效
- **THEN** 吸附与展开 SHALL 直接落位，不播放过渡
