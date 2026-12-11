# 设计：Lares Model Governance v1

> 规格阶段设计；不代表 gateway、账本、看板或凭据导入已经实现。

## 1. 总体架构

```mermaid
flowchart LR
  RUN[Run admission] --> LAUNCH[Gateway launch]
  LAUNCH --> TOK[(In-memory token registry)]
  LAUNCH --> RES[BudgetLedger.reserve]
  EXE[RuntimeDriver] -->|loopback + lgw token| GW[ModelGateway]
  GW --> CHECK[origin/token/scope/kill/budget/route checks]
  CHECK -->|allowed| KEY[Inject real key in control plane]
  KEY --> PROVIDER[Provider route]
  PROVIDER --> SET[settle actual/estimated/unknown]
  SET --> LEDGER[(BudgetLedger)]
  LEDGER --> USAGE[UsageEntry + run_event usage.reported]
  USAGE --> BOARD[Local UsageBoard CSV/JSON]
  UNKNOWN[timeout/connection loss] --> RECON[Run Reconcile]
  RECON --> SET
  RUN -->|terminal/cancel| REL[release remainder + revoke token]
```

控制面是唯一真实 key 边界；provider request/response body 不进入 event、usage 或 board。gateway 的网络监听只绑定 `127.0.0.1`/`::1` 随机端口，token 只在进程内按 hash 索引。

## 2. 接口草图

```ts
interface ModelGateway {
  launch(input: {
    runRef: string; botRef: string; routeRef: string;
    runtimeKind: string; wire: 'openai-responses'|'anthropic-messages'|'openai-chat';
    ttlSeconds: number;
  }): Promise<GatewayToken>;
  forward(request: LoopbackModelRequest): Promise<ModelResponse | GatewayError>;
  revoke(tokenRef: string, reason: 'terminal'|'cancel'|'kill_switch'): Promise<void>;
}

interface BudgetLedger {
  reserve(input: ReservationInput): Promise<Reservation>;
  settle(input: { reservationRef: string; usage: UsageMeasured }): Promise<Settlement>;
  release(input: { reservationRef: string; reason: 'terminal'|'cancel'|'reconcile' }): Promise<Release>;
  inspect(ref: string): Promise<ReservationSnapshot>;
}

interface UsageRepository {
  append(entry: UsageEntry): Promise<{ entryRef: string; replayed: boolean }>;
  board(query: { ownerRef: string; range: string; group: 'bot' }): Promise<UsageBoard>;
}
```

`GatewayToken` 的公开形状是 `schema`、`token_ref`、一次性返回的 `token`、loopback `base_url`、`expires_at`、`scope` 和 `reservation_ref`；数据库/状态文件只保留 token hash、ref、scope、expires/revoked 和 reservation ref，不保存明文 token/key。

## 3. 七步拒绝链

严格按如下顺序短路，避免泄露更深层信息：

1. 来源非 loopback 或 Host 不匹配 → 403 `non_loopback_origin`。
2. token 缺失/格式错误/hash 不匹配 → 401 `gateway_token_invalid`。
3. token expired、revoked、Run 已终态 → 401 `token_expired`。
4. Bot 不允许 route/model → 403 `bot_not_authorized`。
5. kill switch 已启用 → 503 `kill_switch_engaged`。
6. 预算无法 reserve → 402 `budget_exhausted`。
7. route 或真实 key 不可用 → 503 `route_not_configured`。

所有错误是安全的 `{error:{code,message,retryable,recovery}}`，不含 key 片段、上游 URL、raw provider error、prompt 或请求正文。

## 4. BudgetLedger 与 unknown 成本

账本不变量：`reserved = active reservations`；settle 只接受同一 owner/run/reservation 且未结算的请求；重复 settle 返回 replay；actual/estimated 按成本结算并释放差额；unknown 不释放对应 reservation，写 `cost_state:'unknown'`，由 reconcile 确认后 settle 或 release。Run 终态释放剩余已知预留，但 unknown 部分只能按 reconcile/cancel policy 释放。

一次 gateway request 的生命周期：

```mermaid
sequenceDiagram
  participant D as Driver
  participant G as Gateway
  participant L as Ledger
  participant P as Provider
  D->>G: request(lgw token)
  G->>L: reserve(delta)
  alt reserve denied
    L-->>G: budget_exhausted
    G-->>D: 402 safe error
  else reserved
    G->>P: forward with control-plane key
    alt usage returned
      P-->>G: response + usage
      G->>L: settle(actual|estimated)
    else response uncertain
      G-->>D: unknown/reconcile_required
      G->>L: settle(unknown), keep reservation
    end
  end
```

`UsageEntry` 最小字段：`entry_ref`、owner/run/bot/runtime/route/model refs、tokens（各维度可为 unknown）、`cost_state`（`actual|estimated|unknown`）、`cost_minor?`、latency/ttft、outcome、reservation_ref、created_at。未知不是数字 0。

## 5. UsageBoard

`assistant.usage_board.v1` 按 `bot_ref × day` 聚合 `runs`、`completed`、`failed`、`denied`、duration、tokens、`cost_minor`、`cost_unknown_entries` 和 `unknown_entries`。unknown 成本从 `cost_minor` 排除并单列；没有有效成功/失败样本时 `success_rate` 为 null。只支持本地 JSON/CSV projection；不引入 install id、硬件画像、第三方 analytics 或远程 export。

## 6. 凭据导入边界

`credentials.import` 只接受 owner 会话发起的显式请求，必须记录来源描述、scope（Bot/route）、过期/撤销方式，并通过 Tier 2 Approval。控制面不主动扫描钥匙串、`~/.claude`、`~/.codex` 或任意 CLI auth 文件；用户可先提供已选择的安全输入，再由控制面写入既有加密 credential store。导入结果只返回 ref/status，不返回 key。撤销必须生成审计事件并 revoke 受影响 token；已有不确定 request 仍按 reconcile 处理。

## 7. 失败恢复与安全

| 失败 | 结果 | 恢复 |
| --- | --- | --- |
| 非 loopback/坏 token/过期 | 对应七码，拒绝转发 | 不重试 provider |
| budget exhausted | 402，写 denied usage | ask owner / 调整预算 |
| route/key 不可用 | 503，写 error usage | 修 route 后新 command |
| provider timeout/断线 | usage unknown，reservation 保留 | Run reconcile，不自动重放 |
| gateway 进程重启 | 旧 token 全失效 | 新 Run/token；旧 Run reconcile |
| Run cancel/terminal | revoke token，释放已知剩余 | unknown 部分按 reconcile |
| import 被拒/撤销 | 不创建可用 credential | 重新走显式 Approval |

## 8. 迁移、测试矩阵与实现验收

旧 `UsageEntry` 先 shadow rollup；无法判断 cost state 的数据进入 unknown。ledger 写入采用 additive reservation/settlement 记录和 idempotency ref，禁止把旧总额覆写为新估算。测试覆盖：七码顺序、loopback/restart、token scope/TTL、reserve/settle/release/replay、unknown 保留、UsageBoard 聚合/导出、credential import scope/撤销、无外传（拦截非 loopback fetch）。

后续实现验收命令：`bun test tests/model-gateway.test.ts tests/model-gateway-budget.test.ts tests/model-gateway-deny.test.ts tests/usage-board.test.ts tests/credential-import.test.ts`、`bun run typecheck`、`bun run lint`、`bun run notices`、`openspec validate lares-model-governance-v1 --strict --no-interactive`。本阶段只运行三个 OpenSpec validate。
