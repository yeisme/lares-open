# Lares 审批链路加固 v1

## 目标

关闭上一轮安全评审留下的 4 个非阻塞项，不放宽任何服务端规则。

## 边界

- 只改本仓后端；不触碰 `client/personal-assistant`。不改名 `@pa/*`、`assistant.*`、`pa.*`。
- H1 `approveActionIntent` 只接受待审批状态（`awaiting_approval`，以及已持久化中间态 `approved` 用于恢复），其余 409 `intent_not_pending`。
- H2 MCP `approval.decide` / CLI `approval decide` NEVER auto-fill Tier 2 guards (a guard read in the same call proves nothing). Missing `payload_digest`/`intent_revision` -> 412 `guard_required` with the preview in error details. New read-only `approval.preview` (MCP) / `approval preview` (CLI). The CLI may fill guards only on an interactive TTY after printing the preview and reading an explicit `y`; `--yes` and non-TTY still require `--digest`/`--revision`. `approval.decide` is `confirm_required`.
- H3 Real risk path: `decideApproval` mutated Approval/Run before the throwing `paNative.onApprovalDecided`. Now the intent is persisted as `approved` (existing enum value; receipt_ref minted once, used as executor idempotency key, resume from `approved` at most once via `execution_attempts`), the native execution runs BEFORE any approval/run mutation or notification, then `succeeded`; on failure the intent is `failed` + `execution_error_code`, which is terminal (consistent with `approveActionIntent`). Post-execution narration failures are logged and never undo an executed approval. `completeApprovedToolAction` requires revision == pending.intentRevision + 1.
- H4 Credential proxy: resolve hostname, reject if ANY address is blocked (net.BlockList + unwrapping of mapped/compatible/NAT64/6to4 to the embedded IPv4; CGNAT, benchmarking, multicast, reserved, broadcast, fe80::/10, fec0::/10, ULA, ff00::/8), connect to the pinned IP keeping Host/SNI, manual redirects with per-hop revalidation; cross-host hops forward only accept/accept-language/content-type/user-agent and refuse 307/308 with a body.
