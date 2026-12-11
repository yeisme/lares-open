# Capability: import

## ADDED Requirements

### Requirement: Preview
`POST /v1/import/preview` (`hermes`|`openclaw`|`agentes_chat`) SHALL be owner-scoped, cap bodies at 2 MiB (413 `payload_too_large`), write no user data, and retain a sanitized 15-minute preview returning `{preview_id, source, expires_at, dropped_secrets, items}`. Secret keys (`api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key`) and tokens (`sk-`, `pat_`, `ghp_`, `xox`, `Bearer `) SHALL be stripped into `dropped_secrets` without logging payloads.

#### Scenario: Secrets
- **WHEN** a payload contains an `api_key` and a `Bearer` value
- **THEN** neither SHALL appear in the response and `dropped_secrets` SHALL count both

### Requirement: Apply
`POST /v1/import/apply` with `{preview_id, item_ids?}` SHALL require `Idempotency-Key` (400 `idempotency_key_required`), return 201 `{applied, skipped}` on first apply and 200 on replay, and reject unknown/foreign (404) or expired (410) previews. Bots SHALL be created via `createBot`, skills via the registry (`disabled`, `imported`), and routines as scheduled todos without auto-execution; existing items SHALL be skipped.

#### Scenario: Replay
- **WHEN** apply is repeated with the same key
- **THEN** the response SHALL be 200 with an identical body and nothing SHALL be created twice

### Requirement: Parsers
Parsers SHALL be pure and tolerant, live in `src/import/`, and map fields only. The agentes.chat parser reads the documented `agenteschat.bundle` shape and reports channels, memory notes and to-dos as gaps.

#### Scenario: Junk input
- **WHEN** a parser receives `{}`, an array or wrongly typed fields
- **THEN** it SHALL NOT throw
