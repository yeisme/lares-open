# swarm-situational-brief Specification

## Purpose

让有权参与编队的成员读到同一时点的目标、黑板和待决事项，并让操作员区分一次留言、一次获准的唤醒及一个已完成的任务。

## Requirements

### Requirement: 有界的工作区态势简报

控制面 SHALL 通过 `GET /v1/swarm/situational-brief` 返回 `assistant.swarm_situational_brief.v1`，按 owner、记忆读取权限及资产 ACL 过滤。简报 SHALL 包含活跃目标、编队成员与角色、最近黑板留言、待人工决策、共享资产、移交及预算余量。未知金额 MUST 保留 null。

#### Scenario: 小上下文读取并复查同一支编队
- **WHEN** 调用方传入 `team_ref` 和 `compact=1`
- **THEN** 简报采用 400 个估算 token 的预算，每队最多两条最近留言。默认档预算为 2,000，每队最多五条，必要时继续裁剪。
- **AND** 对相同投影再次提交匹配的 `If-None-Match` 时返回 304 和空正文。

#### Scenario: 锁屏读取
- **WHEN** 设备锁定时读取简报
- **THEN** 返回 `device_locked: true` 和 `redacted: true`，遮盖私密正文并过滤敏感资产。

### Requirement: 原生 Bot 提示上下文与隔离

对参与至少一支活跃编队的原生 Bot，回复服务 SHALL 将有权限的简报作为只读事实注入提示，并提供 Tier 0 工具 `swarm_situational_brief`。黑板正文 MUST 作为成员消息处理，不能授予工具权限或代替人类审批。

#### Scenario: 普通成员和隔离会话看到不同的上下文
- **WHEN** 普通成员在原生回复路径工作
- **THEN** 可收到简报；切换到 incognito 或 D1 委派叶线程后，回复上下文省略简报，原生工具拒绝获取它。
- **AND** 外部受控 Bot 的工作区标出隔离边界，不能据操作者可见的态势条推断外部运行时已获得工作区提示。

### Requirement: 黑板唤醒的四层服务端护栏

`POST /v1/teams/:ref/swarm-board/post` SHALL 默认仅记录留言。`wake_mentions: true` MUST 对目标 Bot 执行幂等校验、设备锁检查、自动回合熔断和 workspace / team / bot / run 预算预检，入队后逐成员返回回执。

#### Scenario: 重复唤醒同一成员
- **WHEN** 已解锁设备用同一个 `Idempotency-Key` 重放相同唤醒请求
- **THEN** 返回原 `seq` 与 `replayed: true`，只入队一次。相同键配不同载荷返回 409，缺少键返回 400。

#### Scenario: 锁屏、超出回合配额或预算不足
- **WHEN** 锁屏时提交留言
- **THEN** 服务端返回 423。已解锁时超出 `max_auto_turns` 的目标进入 `suspended_for_ruling`，等待人类裁决。预算预检失败时不得入队；执行结果未知的 Bot 应跳过并提示对账。

### Requirement: CLI 与 MCP 蜂群操作等价

CLI SHALL 提供 `pa swarm brief`、`pa swarm view`、`pa swarm post`。MCP SHALL 公布只读资源 `pa://swarm/brief`，并通过 `pa.search` 发现、`pa.execute` 执行 `swarm.brief`、`swarm.view`、`swarm.post`。所有入口 MUST 共用 owner 范围、脱敏和唤醒规则。

#### Scenario: 从自动化客户端检查并发布
- **WHEN** 操作者读取简报，按 team_ref 查看黑板，再用稳定幂等键显式唤醒被提及的成员
- **THEN** CLI 的 `--compact`、`--wake-mentions` 和 MCP 的 `compact`、`wake_mentions` 映射到同一服务语义，发布回执包含黑板序号，入队状态独立于任务完成证据。
