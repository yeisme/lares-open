# Tasks

- [x] 1. H1 `approveActionIntent` 状态门禁与逐状态单测。
- [x] 2. H2 MCP/CLI 自动补 Tier 2 守卫与预览摘要，含测试。
- [x] 3. H3 `approved` 中间态先持久化、失败回滚/`failed`+错误码、receipt_ref 幂等，含抛错回调测试。
- [x] 4. H4 credential proxy DNS 固定、封锁地址复核、手动重定向逐跳校验，含注入 resolver 测试。
- [x] 5. `bun test`、`bun run typecheck`、`openspec validate --strict`。
- [x] 6. Review fixes: no guard auto-fill (412 `guard_required`, `approval.preview`, TTY-only CLI confirm), failed terminal + single resume + idempotency key, execution before mutation, full blocked-address table, safe cross-host redirect headers.
- [x] 7. Runtime verification (2026-11-12, Bun 1.4.2): local `Bun.serve` TLS with self-signed cert for `pinned.example.test`, fetch to `https://127.0.0.1:<port>` with `Host` + `tls.serverName` → 200 and Host preserved; without `serverName` → `ERR_TLS_CERT_ALTNAME_INVALID`. Pinned-IP TLS verifies against the original hostname.
