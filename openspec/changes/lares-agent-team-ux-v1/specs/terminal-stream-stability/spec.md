## ADDED Requirements

### Requirement: 终端连接生命周期 SHALL 只由 threadRef、transport 与能力就绪决定

`TerminalView` 的 WebSocket 连接 SHALL 只在 `transport`、`threadRef` 或能力就绪（`capsPending` 从 true 变为 false）变化时建立或关闭。回调类属性（`onSnapshotText` 等）MUST 通过 ref 读取，不得出现在连接 effect 的依赖中；重试计数 MUST 保存在连接闭包内，不得以 state 形式触发连接重建。

#### Scenario: 父组件重渲染不触发重连

- **WHEN** BotsPage 每秒因快照更新重渲染 10 次，且每次传入新的内联 `onSnapshotText`
- **THEN** 同一 `threadRef` 的 `openTerminal` 调用次数 SHALL 保持为 1
- **AND** 状态条 SHALL 不出现「正在重连」

#### Scenario: 切换线程才重连

- **WHEN** 用户从线程 A 切到线程 B
- **THEN** A 的连接 SHALL 被关闭一次，B 的连接 SHALL 被建立一次

#### Scenario: 降级——能力未声明

- **WHEN** 控制面未声明 `fleet_terminal_v2`
- **THEN** 视图 SHALL 退回只读快照 `transport.read(threadRef, 300)`，并标注「只读快照 · 终端流未开放」
- **AND** SHALL 不尝试建立 WebSocket

### Requirement: 终端帧 SHALL 按 seq 增量渲染并合帧

终端帧 SHALL 按 `seq` 单调接收，丢弃 `seq` 小于当前值的帧；渲染 MUST 只重新解析发生变化的行，并在同一动画帧内只提交最后一帧。

#### Scenario: 长输出不卡主线程

- **WHEN** 以每秒 30 帧推送累计 10k 行输出，视口 1440×900
- **THEN** 超过 50ms 的主线程长任务占比 SHALL 不超过 5%
- **AND** 输入回显延迟的 p95 SHALL 不超过 100ms

#### Scenario: 乱序帧

- **WHEN** 先收到 `seq=12` 再收到 `seq=11`
- **THEN** 画面 SHALL 保持 `seq=12` 的内容

#### Scenario: 降级——基准不达标

- **WHEN** 行级 diff 方案在基准中长任务占比仍超过 5%
- **THEN** 实现 SHALL 切换到 xterm 类终端模拟渲染，且对外属性与测试 id 保持不变

### Requirement: 重连 SHALL 有上限、有抖动、有可见状态

断线后 SHALL 按 1s、2s、4s、8s、15s 退避并叠加 ±20% 抖动，最多 5 次；状态条 MUST 显示「正在重连（n/5）」，达到上限后 MUST 停在「已断开 · 手动重连」并提供按钮。致命错误码（`not_found`、`origin_forbidden`、`fleet_requires_auth`、`feature_disabled`）MUST 不重连。

#### Scenario: 网络抖动后恢复

- **WHEN** 连接在第 2 次重连时成功
- **THEN** 状态条 SHALL 回到「已连接」，重试计数清零

#### Scenario: 达到上限

- **WHEN** 5 次重连全部失败
- **THEN** SHALL 不再自动重连，显示「已断开 · 手动重连」

#### Scenario: 致命错误

- **WHEN** 服务端返回 `fleet_requires_auth`
- **THEN** SHALL 显示「需要重新登录」与去登录的入口，且不安排任何重连
