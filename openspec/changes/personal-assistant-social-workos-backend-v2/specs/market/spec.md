# Capability: market

## ADDED Requirements

### Requirement: Declarative digest-locked blueprints
Blueprints and org-packs SHALL be declarative manifests with a SHA-256 digest and SHALL NOT carry executable code. The control plane SHALL ship at least 18 built-in blueprints and 4 flagship org-packs (5, 6, 5 and 5 bots).

#### Scenario: Digest mismatch
- **WHEN** an imported manifest digest differs from the recomputed SHA-256
- **THEN** the control plane SHALL return 400 `invalid_argument`

### Requirement: Import SHALL fail closed
`POST /v1/market/import` SHALL reject the whole payload with 400 `invalid_argument` and a field path when it contains a script field, an unknown permission enum, an appearance over 16KB, or a suspected secret such as `sk-`. Nothing SHALL be partially imported.

#### Scenario: Malicious blueprint
- **WHEN** a blueprint contains a `script` field and an `sk-` secret
- **THEN** the response SHALL be 400 `invalid_argument` and no blueprint SHALL be stored

#### Scenario: Unknown permission
- **WHEN** a manifest requests a permission outside the allowed enum
- **THEN** the response SHALL be 400 `invalid_argument`

### Requirement: Tryout SHALL have zero write permission
`POST /v1/market/tryout` SHALL return a preview of style, skeleton animation and tool plan, and SHALL mark every external write tool as blocked without performing any side effect.

#### Scenario: Tryout with a write tool
- **WHEN** a blueprint plan includes a Pinax write
- **THEN** the plan SHALL mark it `blocked` and no external write SHALL occur

### Requirement: Idempotent install with readiness
`POST /v1/market/install` SHALL require an Idempotency-Key. The same key and payload SHALL return the original install; the same key with a different payload SHALL return 409 `idempotency_conflict`. Missing connectors or MCP tools SHALL be returned in `readiness[]` without blocking.

#### Scenario: Replay
- **WHEN** the same install is posted twice with one key
- **THEN** exactly one install record SHALL exist

#### Scenario: Missing connector
- **WHEN** a pack needs an absent connector
- **THEN** the response SHALL list it in `readiness[]` with status missing
