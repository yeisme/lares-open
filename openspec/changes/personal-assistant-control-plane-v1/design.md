# 设计：控制面最小纵切

## 数据流

~~~mermaid
flowchart LR
  U[User or Observation] --> P[Proactivity Controller]
  P -->|run_lead/run_research| D[Product Run Dispatcher]
  D --> H[Hermes Adapter]
  H --> R[Run Reconciler]
  R --> E[Execution Receipt]
  E --> C[Commitment Loop]
  C --> S[Snapshot/Event Projection]
  S --> API[HTTP + SSE]
~~~

## 状态边界

Goal：draft -> active -> waiting|due|running -> waiting_approval|blocked -> completed|cancelled。

Run：accepted -> running -> completed|failed|cancelled|unknown -> reconcile_required。

Observation：new -> consumed|duplicate。source_event_id 在 owner/user scope 内唯一。

Approval：pending -> approved|denied|expired，决定绑定原始 run_ref 和 revision。

## Repository

首期使用进程内 repository，使状态机和 HTTP contract 可在无外部依赖时验证。接口按 aggregate store 分层，后续可以用 Drizzle/PostgreSQL 替换实现，不改变 resource/event contract。内存实现不代表持久化或多进程安全。

## Hermes adapter

Hermes adapter 只接收 inputRef、API-owned sessionRef、profile revision、idempotency key 和 bounded instruction ref；不得接收 credential、provider payload、任意 executable 或 raw user prompt。

## Proactivity

每次 tick 先查 Goal 是否 due、是否有未消费 Observation、是否处于 cooldown/quiet hours/paused/kill switch，再决定 no_change|run_lead|run_research|notify|ask_approval|suppress。重复 source_event_id 或 decision_key 不创建第二个 Run。

## API

~~~text
GET  /v1/capabilities
POST /v1/goals
GET  /v1/goals
GET  /v1/goals/{goal_ref}
POST /v1/goals/{goal_ref}/observations
GET  /v1/goals/{goal_ref}/runs
GET  /v1/runs/{run_ref}
GET  /v1/runs/{run_ref}/events
POST /v1/runs/{run_ref}/stop
POST /v1/runs/{run_ref}/approval
GET  /v1/ui/snapshot
GET  /v1/ui/events?cursor=<opaque-cursor>
POST /v1/internal/tick
~~~

所有 API 先接受 X-User-Ref；缺失身份返回 401。跨用户 ref 返回 404，避免泄露资源存在性。

## Failure semantics

- Hermes permission denied：Run 不创建或标记为 permission_denied，不保留新的 submission reservation。
- Transport timeout/5xx/response read interruption：Run=unknown，只暴露 reconcile。
- Cursor expired：返回 cursor_expired，client 必须重新获取 snapshot。
- Goal completion：必须由显式 completion evidence 或人工确认；Run completed 不自动完成 Goal。
