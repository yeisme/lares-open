# web-workbench-projection Specification

## Purpose
Define the behavioral contract and invariants for web workbench projection in Lares, covering 默认连接模式在控制面不可用时必须 Fail Closed; Snapshot 与 SSE 事件游标恢复必须保证幂等与单调性; Tier 2 审批必须绑定 Revision 与 Payload Digest 且 Tier 3 默认禁用; Unknown 与 Reconcile Required 状态禁止盲目重试.
## Requirements
### Requirement: 默认连接模式在控制面不可用时必须 Fail Closed
当 URL 未显式携带 `?mode=mock` 且控制面 BFF 不可达或未声明所需 capability 时，客户端 MUST 呈现诚实的 `Control Plane Unavailable` 状态并禁用所有写入入口，MUST NOT 静默回退到演示种子或伪造本地提交成功。

#### Scenario: 无后端直接打开工作台
- **WHEN** 浏览器打开默认 `#/today` 且 `/v1/capabilities` 请求失败或连接拒绝
- **THEN** 页面显示控制面不可达阻断提示、correlation 诊断操作与重试连接按钮
- **AND** 快速意图输入与业务变更按钮保持禁用且不加载任何模拟数据

### Requirement: Snapshot 与 SSE 事件游标恢复必须保证幂等与单调性
客户端 MUST 按 `event_id` 去重并校验 `aggregate_revision` 单调递增；当收到 `410 cursor_expired` 或 Herdr `events_lost` 时，客户端 MUST 将同步状态置为恢复中，丢弃陈旧事件缓存并重新获取完整快照。

#### Scenario: 订阅收到 events_lost 或游标过期
- **WHEN** 事件流返回 `events_lost` 或 `cursor_expired`
- **THEN** 界面展示同步恢复状态横幅并重新拉取 `ui_snapshot`
- **AND** 客户端使用最新快照整体替换本地投影，不将旧事件重放到新快照之上

### Requirement: Tier 2 审批必须绑定 Revision 与 Payload Digest 且 Tier 3 默认禁用
客户端提交 Tier 2 `ActionIntent` 批准时 MUST 同时发送 `Idempotency-Key`、`intent_revision`、`payload_digest` 与认证引用；若预览期间 `revision` 或 `payload_digest` 发生变化，客户端 MUST 阻止确认并要求重新核对。Tier 3 动作 MUST 呈禁用态并展示安全手动替代路径。

#### Scenario: 审批预览期间后台意图版本更新
- **WHEN** 用户打开 Tier 2 动作预览弹窗后收到同一 `ActionIntent` 的新 `revision` 或新 `payload_digest`
- **THEN** 原确认按钮立即失效并提示预览内容已变更
- **AND** 用户必须刷新预览核对最新摘要后才能提交批准

### Requirement: Unknown 与 Reconcile Required 状态禁止盲目重试
当 `ActionIntent`、`ProductRun` 或 `CommitmentLoop` 处于 `unknown` 或 `reconcile_required` 状态时，客户端 MUST NOT 提供直接重发副作用的普通重试按钮，只允许发起单步对账（`reconcile`）；仅在对账明确返回 `confirmed_not_applied` 后才允许使用原业务幂等身份重新提交。

#### Scenario: 外部写入超时进入 unknown
- **WHEN** 动作提交返回 `provider_unknown` 或状态变为 `unknown`
- **THEN** 界面隐藏普通重试按钮，突出显示「发起对账」操作与关联回执引用
- **AND** 在对账未返回 `confirmed_not_applied` 前禁止再次触发同一外部写入

### Requirement: 会话权威与生命周期不得跨层混同为 Goal 完成
客户端 MUST 独立显示 `Goal`、`ProductRun`、`Hermes API Session`、`Canonical Bot Chat` 与 `Herdr Pane` 的来源和生命周期状态；Bot `queued`、Herdr `working` 或单个 `ProductRun` 终态 MUST NOT 被客户端推导渲染为 `Goal` 已完成。

#### Scenario: ProductRun 完成但 Goal 仍在巡检
- **WHEN** 某 `Goal` 关联的 `ProductRun` 变为 `completed` 而 `Goal.status` 仍为 `active` 或 `waiting`
- **THEN** Run 列表显示该次运行已完成，但 Goal 仍显示 `active` 或 `waiting`
- **AND** 界面不把单次运行终态展示为长期目标已达成

### Requirement: 锁屏脱敏与本地存储零隐私正文残留
当设备事实处于 `locked` 或开启锁屏隐私遮罩时，所有非 `public` 敏感度的通知与动作意图 MUST 仅显示 `redacted_preview` 并仅开放 `lockScreenSafe` 动作。客户端 `localStorage` MUST 只保存非敏感布局/主题偏好，严禁保存输入框草稿、会话文本、通知内容或凭据。

#### Scenario: 切换至锁屏状态查看私密提醒
- **WHEN** 设备处于 `locked` 状态且存在 `personal` 或 `sensitive` 级别通知与 Tier 2 待审批意图
- **THEN** 界面隐藏敏感正文与收件人详情，只展示 `redacted_preview` 与解锁提示
- **AND** 检查 `window.localStorage` 不包含任何业务正文、草稿或密钥字段

