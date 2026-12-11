# fleet-hub Specification

## Purpose
Define the behavioral contract and invariants for fleet hub in Lares, covering Hub SHALL expose lares.fleet.v1; Fleet writes SHALL be idempotent; Node link SHALL use hardened SSH options; Placement SHALL explain its choice.
## Requirements
### Requirement: Hub SHALL expose lares.fleet.v1
The control plane SHALL serve `/v1/fleet/*` endpoints, an SSE stream at `/v1/fleet/events` with cursor replay, and a terminal WebSocket, as specified in `docs/fleet/contract.md`.

#### Scenario: Cursor expired
- **WHEN** a client resumes the fleet event stream with a cursor older than the retained log
- **THEN** the Hub SHALL respond 410 `cursor_expired`

### Requirement: Fleet writes SHALL be idempotent
Every fleet write endpoint SHALL require an `Idempotency-Key` and SHALL replay the prior result for a repeated key.

#### Scenario: Missing key
- **WHEN** a dispatch request has no `Idempotency-Key`
- **THEN** the Hub SHALL respond 400 `idempotency_key_required`

### Requirement: Node link SHALL use hardened SSH options
Remote node links SHALL use `BatchMode=yes`, `PasswordAuthentication=no`, `StrictHostKeyChecking=yes` and a Lares-owned known_hosts file, and SSH targets SHALL be validated against a strict character allowlist with no shell interpolation.

#### Scenario: Malicious target
- **WHEN** a probe is requested for a target containing spaces, quotes or option prefixes
- **THEN** the Hub SHALL reject it with `invalid_argument`

### Requirement: Placement SHALL explain its choice
Automatic placement SHALL score only connected machines that have the requested runtime and SHALL return human-readable reasons for each candidate.

#### Scenario: Auto dispatch
- **WHEN** a thread is dispatched with `machine_ref: auto`
- **THEN** the response SHALL include the chosen placement and its reasons

