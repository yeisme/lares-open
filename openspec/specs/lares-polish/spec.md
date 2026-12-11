# lares-polish Specification

## Purpose
Define the behavioral contract and invariants for lares polish in Lares, covering 场景工具条不溢出; 不展示空类型; 恢复胶囊只在需要时出现.
## Requirements
### Requirement: 场景工具条不溢出
今天、Bots、工作、资料、设置在 1440、1024、390 宽、明暗两套主题下 MUST NOT 横向溢出文档；资料工具条在 ≥1024 宽 MUST 保持一行，「上传」不单独换行。

#### Scenario: 1440 宽打开资料
- **WHEN** 用户在 1440 宽打开 `#/library`
- **THEN** 搜索、Bot、筛选、排序、视图切换与「上传」在同一行

### Requirement: 不展示空类型
资料的类型芯片 MUST NOT 列出数量为 0 的类型，当前选中的类型除外。

#### Scenario: 没有微应用资产
- **WHEN** 微应用数量为 0 且未被选中
- **THEN** 芯片行里没有「微应用」

### Requirement: 恢复胶囊只在需要时出现
顶栏 MUST 只在存在恢复原因（例如事件丢失）时显示「恢复同步中」；正常加载的快照 MUST 显示普通的连接状态。

#### Scenario: 模拟模式首次加载
- **WHEN** 以 `?mode=mock&scenario=agent_team_ops` 打开且没有模拟事件丢失
- **THEN** 顶栏没有 `recovery-banner`

