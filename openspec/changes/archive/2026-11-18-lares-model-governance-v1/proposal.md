# Lares Model Governance v1

## Why

前序 `lares-execution-spine-v1` 已要求执行器只经过 loopback credential gateway、预算先 reserve、unknown 成本不显示为零；`lares-run-kernel-v1` 又要求不确定的 Run 不重放并保留可 reconcile 的事实。本 change 将这些要求收敛为 `ModelGateway`、`BudgetLedger`、`UsageEntry/UsageBoard` 和凭据导入边界，确保每次模型调用都有短期授权、预算账本和本地审计。

没有这层合同，执行器可能直接读取自己的 key，预算只能记录在某个产品路径，流中断可能把成本记为 0，或看板把未知成本隐藏在成功率里。本 change 冻结拒绝顺序、token 生命周期、reserve/settle/release、unknown 成本和无外传边界。

## What Changes

1. 定义 loopback-only `ModelGateway`、`lares.gateway_token.v1`、token scope/TTL/revoke 和 provider key 注入边界。
2. 定义 `BudgetLedger` 的 reserve、settle、release 账务不变量；unknown 成本保留 reservation，等待 reconcile/cancel。
3. 定义 `UsageEntry` 与 `assistant.usage_board.v1` 的字段、聚合、unknown 单列和 CSV/JSON 导出。
4. 固定七个稳定拒绝码及检查顺序：`non_loopback_origin`、`gateway_token_invalid`、`token_expired`、`bot_not_authorized`、`kill_switch_engaged`、`budget_exhausted`、`route_not_configured`。
5. 固定凭据显式导入、Tier 2 Approval、作用域和撤销边界；禁止静默扫描、执行器直连和任何正文/凭据外传。
6. 固定测试矩阵、迁移策略和后续实现验收命令；本阶段只冻结规格。

## Dependencies

- `lares-control-plane-application-v1`：Application Command/Result、错误/恢复和 owner scope。
- `lares-execution-spine-v1`：`CredentialRefProxy`、gateway token、UsageEntry、run event 与本地看板方向。
- `lares-run-kernel-v1`：Run 状态、unknown/reconcile、Receipt/worker 生命周期；gateway settle 不能绕过 Run 内核。
- 既有 `social-budget` 的 `budget_reserved` 语义和 provider route policy。

## Scope

- 控制面内存 token registry、loopback gateway、route policy、预算账本、usage 写入和本地 usage board。
- token 与 Run/Bot/route/model 绑定，终态 revoke，reserve/settle/release 和 reconcile 连接。
- owner-approved credential import/revoke 合同、审计和敏感信息边界。

## Non-goals

- 不实现真实 provider adapter、模型路由产品、价格表 UI 或远端账单同步。
- 不修改 `src/tests/package/config`，不引入第三方分析 SDK，不发送 telemetry/ping。
- 不静默读取钥匙串、其他 CLI 配置或环境变量中的凭据；不把真实 key 注入执行器 env、日志、事件或 blob。
- 不把 unknown cost 当作 0、失败或可立即释放的预留；不因 budget settle 直接完成 Goal。
- 不支持公网 gateway、固定端口、无 TLS pinning 的外部代理或任意 route/model 请求。

## Owner and boundary

`agent/personal-assistant` 拥有 token、账本、usage canonical state 和显式导入审计。provider 只看到控制面转发的受控请求；执行器只看到短期 `lgw_` token 与 allowlisted base URL。客户端只能消费 UsageBoard projection，不能写账本或 token。

## Compatibility and rollback

沿用已有 `CredentialRefProxy` 和 `budget_reserved`，采用 additive ledger/usage 字段与 shadow rollup；旧 usage 记录无法补齐 cost state 时标为 `unknown`，不猜测金额。关闭 gateway dispatch 时，禁止回退到执行器自带 key；Run 进入 `unknown` 或暂停，待恢复/审计。回滚保留 token revoke、reservation 和 usage evidence，不删除账本记录。

## Stage boundary

本阶段只冻结规格和测试/验收标准。后续实现应先做 fake upstream 和 in-memory ledger，再接 loopback gateway、route policy 和本地 board；本次只运行三个 `openspec validate`。
