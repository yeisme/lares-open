## ADDED Requirements

### Requirement: 单一规范 SSE 实时事件流
前端控制面实时订阅 SHALL 仅通过单一 `ControlPlaneStream` 实例连接规范端点 `GET /v1/ui/events`，并按 `seq` 去重、按 `correlation_id` 聚合，断线重连时 MUST 携带最后游标（`since_seq` 或 `Last-Event-ID`）。切换主导航或工作区工具 MUST 不重建 SSE 连接。

#### Scenario: 断线重连与对账态
- **WHEN** `GET /v1/ui/events` 收到 `device_locked`、`events_lost` 或 `cursor_expired`
- **THEN** 连接状态转入 `reconcile_required` 并提示用户显式对账
- **AND** 前端 MUST 不自动重试可能产生副作用的命令

### Requirement: 配额未知不归零契约对账
`NativeAgentQuotaItemSchema` SHALL 通过增量字段 `measurement_state`（`measured | estimated | unknown`）表达测量状态；当实时窗口探测缺失时，服务端与前端 MUST 将其表示为 `unknown`（UI 渲染「未知」），MUST NOT 投影为 `0%` 或「未使用」。

#### Scenario: 探测缺失时保留未知态
- **WHEN** 某运行时缺少实时窗口探测数据
- **THEN** API 返回 `measurement_state: "unknown"`
- **AND** 配额表该行显示「未知」而非 `0%` 进度条

### Requirement: 严格 Fail-Closed 启动与统一错误恢复
前端启动时 SHALL 先请求 `GET /api/v1/mira/bootstrap`，并将所有 API 错误统一映射为包含 `status`、`code`、`message`、`recovery` 与 `correlation_id` 的结构化视图。未显式携带 `?mode=mock` 时，后端不可用 MUST 显示真实连接状态与恢复建议，MUST NOT 静默回退假数据。

#### Scenario: 后端不可用时的 Fail-Closed 展示
- **WHEN** 控制面返回 503 或网络断开且 URL 不含 `?mode=mock`
- **THEN** 页面显示「控制面不可用」与可操作的 `recovery` 恢复建议
- **AND** 文档中不渲染任何假 Agent、假 Git 变更或假配额数据
