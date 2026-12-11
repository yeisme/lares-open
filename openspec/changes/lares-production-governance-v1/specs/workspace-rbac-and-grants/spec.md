# Workspace RBAC 与 Standing-Grant 常驻授权账本规格

## ADDED Requirements

### Requirement: 多用户 Workspace RBAC 与资源级 ACL SHALL 实施 Fail-Closed 校验
控制面 MUST 持久化 `workspaces`、`workspace_members`（角色枚举 `owner | admin | operator | viewer`）、`actor_identities`（`human | bot_actor`）与 `resource_acls`（覆盖 `bot_ref | team_ref | connector_ref | asset_ref`）。所有受保护控制面路由 MUST 在鉴权后校验当前主体在目标 Workspace 的角色与资源 ACL，未授权请求 MUST 返回 `403 forbidden`；单人桌面版首次启动且无既有 Workspace 时 MUST 自动生成默认个人 Workspace 并绑定本地设备为 `owner`。

#### Scenario: 跨 Workspace 或低角色越权访问
- **WHEN** 已认证用户以非成员身份或 `viewer` 角色请求修改其他 Workspace 的 Bot 或 Connector
- **THEN** 控制面返回 `403 forbidden`，写入拒绝审计记录，且不产生任何状态变更

#### Scenario: 单人桌面首启自动种子化个人 Workspace
- **WHEN** 桌面版控制面首次启动且数据库中不存在任何 `workspaces` 行
- **THEN** 控制面以幂等事务创建默认个人 `personal` Workspace 并将当前 `owner_ref` 与本地设备绑定为 `owner`

### Requirement: Standing-Grant 常驻授权账本 SHALL 支持有界配额与吊销控制
控制面 MUST 通过 `assistant_approval_grants` 持久化常驻授权规则（含 `grant_ref`、`workspace_ref`、`subject_kind`、`subject_ref`、`capability_scope`、`pattern`、`security_mode`、`ask_mode`、`max_uses`、`used_count`、`expires_at`、`revoked_at`、`granted_by_user_ref`）。当 `used_count >= max_uses`、`now >= expires_at` 或 `revoked_at` 非空时，授权规则 MUST 立即失效；`/system` 与 `/inbox` MUST 展示每条常驻授权的剩余次数、过期时间并支持一键吊销。

#### Scenario: 常驻授权次数耗尽或被人类吊销
- **WHEN** 某条 `assistant_approval_grants` 记录的 `used_count` 达到 `max_uses` 或人类在 `/system` 点击吊销写入 `revoked_at`
- **THEN** 后续匹配的动作不再自动放行，并强制退回人工审批队列

### Requirement: `top_level_only` 守卫 SHALL 禁止子代理与外部插件写入常驻授权
所有创建或修改 `assistant_approval_grants` 与 `workspace_members` 的接口 MUST 强制校验请求来源于顶级人类会话（`actor_kind === 'human'` 且 `caller_depth === 0`）。任何 `depth >= 1` 的子 Agent 或 Herdr 终端插件发起高危动作时 MUST 向上冒泡至根人类收件箱，严禁写入永久 `"Always"` 规则或修改 RBAC 角色。

#### Scenario: 子代理尝试创建常驻授权规则
- **WHEN** 运行在 `depth >= 1` 的子 Agent 或 `bot_actor` 调用 `POST /v1/approvals/grants` 试图写入常驻规则
- **THEN** 控制面以 `403 forbidden`（`top_level_only_violation`）拒绝请求并记录安全审计事件

### Requirement: 锁屏状态下常驻授权 SHALL 强制 Fail-Closed 降级
当 `deviceLocked === true` 时，控制面 MUST 在运行时将全部活跃 `assistant_approval_grants` 的有效 `ask_mode` 强制降级为 `'always'`，并同步阻止敏感资产或高危指令的自动放行，直到设备合法解锁。

#### Scenario: 锁屏期间触发原本已授权的规则
- **WHEN** 设备处于 `deviceLocked === true` 状态且 Bot 请求执行已命中 `ask_mode: 'off'` 常驻白名单的动作
- **THEN** 控制面按 `ask_mode: 'always'` 拦截该动作并要求解锁或人工批准后方可执行
