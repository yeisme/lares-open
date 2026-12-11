status: superseded
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# 用量账本与路由规则：后端对接说明

状态：`INTEGRATION_PENDING`（前端与契约派生 mock 已完成并验收；真实控制面尚未联调）。

客户端入口：Web 工作台 `#/stats` 的「用量与花费」(`?tab=usage`)、「速度与 Token」(`?tab=perf`) 与「路由」(`?tab=routes`) 三个分区。

## 能力声明（fail-closed）

`GET /v1/capabilities` 的 `features` 里：

| 字段 | 含义 |
| --- | --- |
| `usage_ledger` | 提供 `GET /v1/usage` |
| `route_policies` | 提供 `GET/PATCH /v1/route-policies*` |

客户端只在值严格为 `true` 时才请求对应端点；缺省即 `false`，分区显示只读提示「控制面未提供用量账本 / 路由规则」，客户端不会在本地估算或推测路由。

## 端点

### `GET /v1/usage?since=<ISO 时间>`

响应 `{ "entries": UsageEntry[] }`，不要求排序（客户端自行处理）。`since` 为下界，可省略。

`UsageEntry`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ref` | string | 必填，账本条目唯一标识 |
| `at` | ISO 时间 | 必填，无法解析的条目被丢弃 |
| `run_ref` / `bot_ref` / `team_ref` | string? | 归属；缺省 = 未归属 |
| `runtime_kind` | `hermes｜herdr_core｜codex｜claude_code｜fake` | 未知值客户端按 `unsupported` 显示 |
| `provider_ref` / `model_ref` / `route_ref` | string? | 提供方、模型、命中的规则 |
| `input_tokens` / `output_tokens` | 非负整数? | 缺省 = 未上报 |
| `cost_minor` | 非负整数? | 最小货币单位（如分、美分），不是小数 |
| `currency` | string? | ISO 4217 币种；与 `cost_minor` 成对出现 |
| `cost_state` | `actual｜estimated｜unknown` | 见下 |
| `cache_read_tokens` / `cache_write_tokens` / `reasoning_tokens` | 非负整数? | 缓存读写与推理 token；缺省 = 未上报。推理 token 计在输出里，客户端不重复相加 |
| `ttft_ms` / `latency_ms` / `queue_ms` | 非负整数? | 首字、整个请求、排队耗时（毫秒）；超过一天、负数、非整数被丢弃；`ttft_ms > latency_ms` 时两个都丢 |
| `outcome` | `ok｜error｜timeout｜unknown`? | 请求结果；其它值丢弃。出错率 = (error + timeout) / 已知结果，`unknown` 与缺省不进分母 |
| `stream` | boolean? | 是否流式 |

语义：

- `actual`：控制面确认的实际花费；`estimated`：按价目表估算；`unknown`：没有可信数字，此时不应带 `cost_minor`。
- 客户端硬规则：缺少金额或币种的 `actual/estimated` 一律降级为 `unknown`；`unknown` 不计入任何金额（绝不当 0）；「已花」只汇总 `actual`，`estimated` 单列，二者不相加；不同币种分开显示，不换算。
- 周期按控制面时钟的滚动窗口计算：客户端以 `ui_snapshot.generated_at` 作为现在，今天 = 最近 24 小时。请保证条目 `at` 与快照时钟同源。
- 「速度与 Token」(`?tab=perf`) 只用上面这些可选字段：每个数字只从报了该字段的条目算，并显示覆盖 n/N；一条都没有就是「—」。输出速度 = `output_tokens / ((latency_ms − ttft_ms) / 1000)`，三者缺一不算。请返回足够覆盖上一个等长周期的条目（建议 60 天），客户端据此算环比。
- 小组预算沿用快照 `agent_teams[].policy.budget_units` 与 `usage.budget_used`，是调度额度「预算单位」，与金额无换算关系。

### `GET /v1/route-policies`

响应 `{ "policies": RoutePolicy[] }`。

| 字段 | 说明 |
| --- | --- |
| `ref`、`name` | 标识与展示名 |
| `priority` | 整数，越小越先匹配 |
| `match` | `{ bot_ref?, team_ref?, tag?, template_name? }`；写了的条件必须全部满足，全空 = 默认规则 |
| `target` | `{ runtime_kind, model_ref? }` |
| `fallback` | `{ runtime_kind, model_ref? }?`，目标失败时改用 |
| `monthly_cap_minor`、`currency`、`spent_minor` | 本月上限与已花（最小单位）；`spent_minor` 缺省 = 已花未知 |
| `state` | `active｜paused`；客户端遇到未知值按 `paused` |
| `revision` | 整数，乐观锁 |
| `updated_at` | ISO 时间 |

匹配语义（客户端试算与服务端应一致）：按 `priority` 升序，跳过 `paused`，取第一条所有已写条件都满足的规则；`tag` 比较忽略大小写与前导 `#`；没有规则命中则走 Bot 自己的运行时。

### `PATCH /v1/route-policies/{ref}`

- 头 `If-Match: <revision>`；不符返回 409，错误码 `revision_conflict`（与待办一致）。
- 体为部分字段：`name、priority、match（整体替换）、target、fallback（null = 清除）、monthly_cap_minor（null = 清除上限）、currency、state`。
- 成功响应 `{ "policy": RoutePolicy }`，`revision` 加 1。

### `POST /v1/route-policies/reorder`

体 `{ "order": [{ "ref": "...", "revision": 3 }, ...] }`，按数组顺序重写 `priority`（建议 10、20、30…）。原子：任一条 `revision` 不符整体 409 `revision_conflict`，不做部分写入。响应 `{ "policies": RoutePolicy[] }`。

## 审计

规则的每次写入都应追加一条审计（出现在「审计日志」）：

- `event_type = route_policy.updated`，`aggregate_kind = route_policy`，`aggregate_ref = <ref>`，`detail` 记变更字段名与新 `revision`，不记录任何凭据。
- 重排使用 `route_policy.reordered`。

## 客户端写入约定

- 写入成功后客户端重拉规则列表，不做乐观更新。
- 409 时对话框保持打开，提示「这条规则刚被别处改过，已载入最新版本」，并用最新版本重填表单。
- 锁屏态与写入 kill-switch 下客户端禁用所有规则写入。

## Mock 对照（仅 `?mode=mock`）

- `agent_team_ops`、`normal`、`base_stress_30` 声明两项能力；`todo_board`、`agent_team_legacy` 等不声明，用于验证只读提示。
- 账本为确定性 30 天种子，锚定快照 `generated_at`，含 `actual / estimated / unknown` 与 CNY、USD 两种币种。
- 规则 `route_shared_edit` 的第一次保存必定返回 `revision_conflict`（模拟另一端先改），第二次用最新 revision 成功，供 e2e 复现冲突路径。

## 待联调

- 真实端点路径与响应形态是否与上表一致。
- `ui_snapshot.generated_at` 与账本 `at` 的时钟同源性。
- `reorder` 端点是否按上述原子语义提供；若后端只支持逐条 PATCH，需要把客户端改为逐条写入并处理部分失败。
