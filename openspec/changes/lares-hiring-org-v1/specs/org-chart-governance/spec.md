## ADDED Requirements

### Requirement: 静态汇报线 SHALL 遵循三态语义并强制环检测

每个已录用员工的 `manager_bot_ref` MUST 保留三态语义：`undefined` 表示未配置汇报关系、`null` 表示显式直属人类 Owner（Board 顶层）、非空字符串表示指向同 owner 下另一名有效员工。写入或更新汇报线（`PATCH /v1/org/bots/:ref/reporting`）时，服务端 MUST 执行有向图环检测；若存在环路（包括自环），MUST 拒绝写入。

#### Scenario: 拒绝形成汇报环路
- **WHEN** 员工 A 汇报给 B，且请求将 B 的 `manager_bot_ref` 设为 A
- **THEN** 系统 SHALL 返回 422 `org_cycle_detected`，保持原汇报关系不变

#### Scenario: 投影层对历史脏数据防环
- **WHEN** `GET /v1/org/chart` 读取到存在环路的异常记录
- **THEN** 投影 SHALL 截断环边并附加诊断标记 `org_cycle`，SHALL NOT 发生无限递归或阻塞接口

### Requirement: 组织绩效投影 SHALL 仅做只读聚合且区分完成与结束

`GET /v1/org/bots/:ref/performance` SHALL 只读聚合员工在指定时间窗口内的 Run 总数、附带 `CompletionEvidence` 的验证通过数、人工审批打回数、平均耗时与预算消耗水位；`session_ended` MUST NOT 计入已验证完工数。

#### Scenario: 区分 session_ended 与 CompletionEvidence
- **WHEN** 某员工完成 5 次 Run，其中 3 次仅 `session_ended`、2 次具备 `CompletionEvidence`
- **THEN** 绩效投影的 `verified_completions` SHALL 为 2，`session_ended_only` SHALL 为 3

### Requirement: Chief of Staff 目标拆解 SHALL 先生成意图契约并经 Board 批准后才落地调度

`POST /v1/org/chief-of-staff/plan` 接收用户高层目标后，MUST 只生成一份待审批的《意图契约》草案（包含拆解后的拟建 Routine、拟建 Staged Playbook 阶段、建议指派员工与预估预算），SHALL NOT 在用户批准前自动创建 Routine 或启动任何工作 Run。

#### Scenario: 未经批准不产生副作用
- **WHEN** Chief of Staff 生成目标拆解草案并推送至「今天」收件箱
- **THEN** 在 Owner 显式批准并核对 digest 之前，系统 SHALL NOT 创建任何 Routine、Playbook 或 Run

#### Scenario: 批准后原子落盘并委托 RoutineService
- **WHEN** Owner 批准该意图契约草案
- **THEN** 系统 SHALL 按草案创建对应的 Routine 与 Playbook 定义，后续触发一律交由 `RoutineService` 执行
