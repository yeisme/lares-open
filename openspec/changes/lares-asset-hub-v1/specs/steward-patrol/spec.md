## ADDED Requirements

### Requirement: Steward 巡检 SHALL 委托 RoutineService 调度并产出可追溯资产简报

Steward 资产管家的每日与每周巡检 MUST 登记为标准 `Routine`（由 `RoutineService` 唯一触发，遵守 slot 幂等、每小时上限与预算熔断），SHALL NOT 在 `server/src/steward/` 内部自建独立定时器。每次巡检完成后 MUST 写入一条 `StewardBrief`（含采集时间戳、各域健康摘要、异常项列表与关联资产引用）。

#### Scenario: 巡检命中异常阈值的告警投递
- **WHEN** 巡检检测到任意 `compute_node` 磁盘使用率超过 85%、任意 Bot 预算达到 80%、或任意订阅距离到期不足 7 天
- **THEN** Steward SHALL 将对应告警写入 `StewardBrief` 并投递至「今天」Attention Inbox，且同一异常在冷却窗口内 SHALL NOT 重复刷屏

### Requirement: 所有整理与变更动作 SHALL 以提案形式受 Proactive Hard-Stop 审批保护

Steward 发现冗余缓存、闲置端口、僵尸任务或超支订阅时，MUST 只创建状态为 `pending_approval` 的 `CleanupProposal`（包含受影响资产列表、预期释放资源、风险评分与不可逆说明），并绑定 `Proactive` Hard-Stop 检查点。未经 Owner 携带匹配 `proposal_digest` 显式批准，系统 SHALL NOT 执行任何删除、移动、停用或外部写操作。

#### Scenario: 拒绝或超时提案不产生副作用
- **WHEN** Owner 拒绝整理提案或提案超过有效期
- **THEN** 提案状态 SHALL 转为 `rejected` 或 `expired`，系统 SHALL NOT 触发任何文件或资源变更

#### Scenario: 批准提案后经 RunKernel 执行并附证据
- **WHEN** Owner 以匹配 `proposal_digest` 批准整理提案
- **THEN** 系统 SHALL 通过 `RunKernel` 执行受控整理动作并生成执行 Receipt，若执行中断进入 `unknown` 则只对账不自动重试
