# commercial-packs-and-onboarding Specification

## Purpose

让工作区主人按业务目标组建 Bot 编队、在不同安装间分发可审阅的团队配置，并根据本机诊断结果选择运行时。

## Requirements

### Requirement: 商业 Quick-Start 模板

能力台 SHALL 允许用户预览四套 Quick-Start 模板的成员角色和用途，再显式组建编队；操作员也可单独新建数字员工。

#### Scenario: 根据工作选择编队
- **WHEN** 打开商业模板库
- **THEN** 可选择全栈研发小队、内容与增长编队、研究与核查小组或日常高管助理；确认后按模板创建 Bot 与编队，并可查看指挥、成员和审阅分工。

### Requirement: Lares Packs 的工作区分发

`GET /v1/packs` SHALL 列出当前 owner 可用的包及安装状态。`GET /v1/packs/export` SHALL 返回脱敏的 `lares.pack.v1`。导入界面 MUST 在提交 `POST /v1/packs/import` 前展示角色、技能及例行任务，提交后显示服务端导入和跳过的数量。

#### Scenario: 将导出的配置包导入另一工作区
- **WHEN** 主人检查导出 JSON，在目标工作区预览并确认导入
- **THEN** 有新增条目时返回 201，全部跳过时返回 200；无效载荷返回错误。导出不携带凭据，重复导入不重复创建同一条目。

### Requirement: 三步开箱引导及 Local Hub 自检

Web SHALL 从能力台或系统页按需打开引导。第一步使用 `GET /v1/onboarding/probes` 检查本机 CLI、Herdr、Local Hub、Aigora 与 BYOK，再用 `POST /v1/onboarding/apply` 应用运行时和使用模式。第二步预览并选择团队包，第三步确认审批、对账、路径和蜂群隔离护栏。

#### Scenario: 本机运行时已安装但服务未就绪
- **WHEN** 诊断返回已安装和未就绪的运行时
- **THEN** 引导分别展示发现与就绪状态，允许重新自检和选择其他运行时。锁屏提交配置时显示 423，只有收到成功回执才显示已应用。

### Requirement: 商业入口的真实与演示模式

目录、包、权益及自检在 live 模式 MUST 使用控制面响应。仅显式 `?mode=mock` 时可呈现演示数据。

#### Scenario: 控制面不可达
- **WHEN** 操作者未打开 mock 且商业 API 不可达
- **THEN** 页面显示错误或不可用状态，不能合成安装、授权或探测成功；成功读取到空列表时显示独立的空状态。
