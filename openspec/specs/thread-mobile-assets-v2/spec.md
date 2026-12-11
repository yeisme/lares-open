# thread-mobile-assets-v2 Specification

## Purpose
Define the behavioral contract and invariants for thread mobile assets v2 in Lares, covering 任务空态交互与一键预设导入; 富交互终端视图与线程联动; 手机端线程只读观测与资产闭环.
## Requirements
### Requirement: 任务空态交互与一键预设导入
当 `/tasks` 视图无匹配任务时，界面 MUST 区分当前筛选导致为空与工作区完全为空，并提供对应一键恢复动作。

#### Scenario: 空工作区一键导入 Herdr 预设
- **WHEN** 用户在空白工作区打开 `/tasks` 并点击「导入 Herdr 研发项目预设」
- **THEN** 客户端调用 `POST /v1/presets/apply` 并立即显示导入的项目与任务，无需刷新页面。

### Requirement: 富交互终端视图与线程联动
`TerminalView` MUST 支持尺寸同步、历史缓冲展示、暂停滚屏、指数退避重连与完整常用控制键；`ThreadDrawer` MUST 支持多线程切换与一键转任务/存资产。

#### Scenario: 暂停滚屏与断线自动重连
- **WHEN** 用户暂停滚屏后有新帧到达，或 WebSocket 连接异常断开
- **THEN** 暂停滚屏时视口位置保持不变并提示新输出，断线时自动指数退避重连并重新申请短期票据。

### Requirement: 手机端线程只读观测与资产闭环
手机端（`< 820px` 与 `apps/mobile`）MUST 提供 `MobileFleetCard` 入口、只读线程快照、触控 `Needs You` 快速回答/Tier 2 审批及锁屏脱敏。

#### Scenario: 锁屏状态下手机端隐藏线程敏感标题
- **WHEN** `device_locked` 为开启状态
- **THEN** 手机端线程与资产列表折叠敏感标题与正文，并禁用写操作。

