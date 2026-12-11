# model-governance Specification

## Purpose
Define the behavioral contract and invariants for model governance in Lares, covering ModelGateway SHALL be loopback-only and issue scoped short-lived tokens; Gateway SHALL enforce the seven rejection codes in a stable order; BudgetLedger SHALL reserve before forwarding and preserve unknown cost; UsageEntry and UsageBoard SHALL keep unknown separate.
## Requirements
### Requirement: ModelGateway SHALL be loopback-only and issue scoped short-lived tokens

ModelGateway SHALL bind only to loopback on a random port, issue `lares.gateway_token.v1` bound to `run_ref`, `bot_ref`, `route_ref` and allowed models, and SHALL keep real provider credentials inside the control plane. Token plaintext SHALL not be persisted.

#### Scenario: Executor connects from a non-loopback origin

- **WHEN** a request has a non-loopback peer or non-loopback Host
- **THEN** gateway SHALL reject it with 403 `non_loopback_origin`
- **AND** it SHALL not contact the provider

#### Scenario: Control plane restarts

- **WHEN** the process that issued a gateway token restarts
- **THEN** the old token SHALL be rejected with 401 `gateway_token_invalid` or `token_expired`
- **AND** the executor SHALL not fall back to a provider key

### Requirement: Gateway SHALL enforce the seven rejection codes in a stable order

The gateway SHALL check, in order, `non_loopback_origin`, `gateway_token_invalid`, `token_expired`, `bot_not_authorized`, `kill_switch_engaged`, `budget_exhausted`, and `route_not_configured`, returning the first applicable stable code.

#### Scenario: Budget is exhausted

- **WHEN** origin, token, scope and kill switch checks pass but reserve fails
- **THEN** gateway SHALL return 402 `budget_exhausted`
- **AND** SHALL not contact the provider
- **AND** SHALL append denied usage metadata

### Requirement: BudgetLedger SHALL reserve before forwarding and preserve unknown cost

Every model request SHALL reserve budget before provider forwarding. `actual`/`estimated` settlement MAY release the difference; `unknown` SHALL retain its reservation until reconcile or an explicit cancel policy confirms release. Settlement SHALL be idempotent by reservation/request reference.

#### Scenario: Provider response is uncertain

- **WHEN** a timeout or broken stream leaves provider acceptance uncertain
- **THEN** UsageEntry SHALL use `cost_state: unknown`
- **AND** the reservation SHALL remain visible
- **AND** the system SHALL not retry the same external request automatically

### Requirement: UsageEntry and UsageBoard SHALL keep unknown separate

The control plane SHALL append owner-scoped UsageEntry records and expose `assistant.usage_board.v1` grouped by Bot and day. Unknown cost SHALL be excluded from `cost_minor`, counted in `cost_unknown_entries`, and exportable only through local CSV/JSON projections.

#### Scenario: Unknown entry appears on a day

- **WHEN** a Bot has one actual cost and one unknown cost entry
- **THEN** board `cost_minor` SHALL include only the actual amount
- **AND** `cost_unknown_entries` SHALL equal 1
- **AND** no remote analytics request SHALL be made

### Requirement: Credential import SHALL be explicit, scoped, auditable, and revocable

The control plane SHALL not scan other CLI directories or keychains. An owner SHALL explicitly identify an import source and scope it to approved Bots/routes; import SHALL require Tier 2 Approval, return only a credential reference/status, and support revoke.

#### Scenario: Unapproved credential import

- **WHEN** a caller requests import without owner approval or scope
- **THEN** no usable credential SHALL be created
- **AND** the response SHALL contain a stable denial code without key material

### Requirement: Model governance SHALL not exfiltrate secrets or provider content

Provider keys, authorization headers, prompts, request/response bodies and raw provider errors SHALL remain inside the control-plane credential boundary or local protected blobs; they SHALL not enter executor environment, events, UsageBoard, logs or remote telemetry.

#### Scenario: Gateway is unavailable

- **WHEN** an executor cannot reach the loopback gateway
- **THEN** Run SHALL pause or become `unknown` according to RunLifecycle
- **AND** it SHALL not connect directly to the provider

