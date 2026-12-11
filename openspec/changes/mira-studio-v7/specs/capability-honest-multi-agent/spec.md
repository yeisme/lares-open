## ADDED Requirements

### Requirement: 原生 Swarm 严格独占 agy 与 kimi
编排能力口径 SHALL 以 `supportsNativeSwarm(runtime)` 为唯一判定。仅 `agy` 与 `kimi` 可创建 `ExclusiveSwarmBoard`（`lares.exclusive_swarm.v1`）。对其余运行时，`swarm-launch` MUST 处于禁用态并显示原因文案；服务端 MUST 拒绝非 Swarm 运行时的群集创建请求，不得静默降级。

#### Scenario: claude_code 会话的群集入口
- **WHEN** 用户在 `claude_code` 会话的编排台查看 `swarm-launch`
- **THEN** 该控件为禁用态并显示"该运行时不具备原生群集能力"
- **AND** 直接提交群集创建请求被服务端拒绝

#### Scenario: agy 会话进入原生 Swarm
- **WHEN** 用户在 `agy` 会话点击可用的 `swarm-launch`
- **THEN** `orchestration-mode` 为 `swarm-native`，看板 schema 为 `lares.exclusive_swarm.v1`

### Requirement: 子代理树为通用默认
所有运行时的默认编排方式 SHALL 为 `SubagentNode` 执行树，深度 MUST 满足 `1 <= depth <= 2`。每个节点 SHALL 呈现 `role`、`runtime`、`model`、`workspace_mode`、`status` 与 `diff_stat`。

#### Scenario: 深度超限被拒绝
- **WHEN** 客户端提交 `depth = 3` 的子代理节点
- **THEN** schema 校验失败，节点不进入 `subagent-tree`

#### Scenario: 默认进入子代理树
- **WHEN** 用户在非 Swarm 运行时会话打开编排台
- **THEN** `orchestration-mode` 为 `subagent-tree`，页面以 `subagent-tree` 呈现节点

### Requirement: /btw 一次性旁路提问零主上下文写入
每个会话 SHALL 可发起 `/btw`（`question` 不超过 4000 字符），返回 `BtwEphemeralResponse`（`lares.btw_ephemeral.v1`），其 `pollutes_main_context` MUST 为字面量 `false`。`/btw` 问答 MUST 不写入主会话消息序列，也不计入 `ContextXRay` 分段。

#### Scenario: 旁路提问不改变主转录
- **WHEN** 用户在 `btw-composer` 提交问题并在 `btw-answer` 收到回答
- **THEN** 主转录的消息计数与提交前一致
- **AND** `context-xray` 的分段数值不变

#### Scenario: 污染标记被拒绝
- **WHEN** 服务端返回 `pollutes_main_context: true` 的响应
- **THEN** schema 校验失败，响应不展示

### Requirement: 机器与唤醒
`tool-machines` SHALL 以 `RemoteMachineWakeRequest`（`wol | cloud_vm | ssh_probe`，`auto_attach_herdr` 默认 `true`）承载多机唤醒，并 MUST 遵守 lares-node 零监听端口与隧道默认仅限回环地址。

#### Scenario: 唤醒远端机器
- **WHEN** 用户对离线机器发起 `wol` 唤醒
- **THEN** 请求携带目标 `machine_ref`，成功后机器状态转为在线且可附着 Herdr
