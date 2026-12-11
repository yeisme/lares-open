# execution-spine Specification

## Purpose
Define the behavioral contract and invariants for execution spine in Lares, covering Run events SHALL form one deduplicated metadata-only spine; Executors SHALL reach models only through the loopback credential gateway; Delegated work SHALL be governed by brief.v1 and an ExecutionReceipt; Executor installs SHALL fail closed without a digest.
## Requirements
### Requirement: Run events SHALL form one deduplicated metadata-only spine
The control plane SHALL record `assistant.run_event.v1` as an Observation subtype keyed by `(owner, dedupe_key)`, merging sources by priority native > hook > transcript, storing bodies and diffs only as local blob references, and SHALL never record unknown token usage as zero.

#### Scenario: Hook and transcript do not double count
- **WHEN** a hook event without a call id and a delayed transcript entry describe the same turn
- **THEN** exactly one `usage.reported` event SHALL exist for that turn
- **AND** its token state SHALL be `actual` only if a native or transcript source reported usage, otherwise `unknown`

#### Scenario: Herdr disconnect is a gap, not a failure
- **WHEN** the Herdr socket disconnects during an active Run
- **THEN** an `observability.gap` event SHALL be recorded and the Run status SHALL remain unchanged

### Requirement: Executors SHALL reach models only through the loopback credential gateway
The control plane SHALL issue short-lived `lares.gateway_token.v1` tokens bound to a run, bot and route, SHALL listen only on loopback with a random port, SHALL keep real provider keys out of executor configuration, and SHALL reserve budget before forwarding.

#### Scenario: Budget exhausted
- **WHEN** a gateway request cannot reserve budget for its bot
- **THEN** the gateway SHALL answer 402 `budget_exhausted` without contacting the provider and SHALL record `usage.reported` with status `denied`

#### Scenario: Non-loopback caller
- **WHEN** a request reaches the gateway from a non-loopback address
- **THEN** the gateway SHALL answer 403 `non_loopback_origin`

#### Scenario: Restart invalidates tokens
- **WHEN** the control plane restarts
- **THEN** every previously issued gateway token SHALL be rejected with 401

### Requirement: Delegated work SHALL be governed by brief.v1 and an ExecutionReceipt
The control plane SHALL accept `assistant.brief.v1` only with all six required sections, SHALL map one brief to one Run and one WorktreeLease within `max_subagent_depth = 2`, and SHALL mark a brief delivered only with a control-plane `ExecutionReceipt` of re-run acceptance commands.

#### Scenario: Missing section
- **WHEN** a brief lacks its acceptance-commands section
- **THEN** the control plane SHALL answer 400 `brief_section_missing`

#### Scenario: Completed without receipt
- **WHEN** a brief Run reports `completed` without an ExecutionReceipt
- **THEN** the brief SHALL become `unknown` and recover only through reconcile
- **AND** the linked Goal SHALL NOT become `completed`

### Requirement: Executor installs SHALL fail closed without a digest
The executor adapter layer SHALL refuse to install any executor artifact lacking a sha256 digest or with a mismatching digest, and SHALL NOT bootstrap language runtimes from the network.

#### Scenario: Registry entry without sha256
- **WHEN** an ACP registry entry provides no sha256
- **THEN** installation SHALL fail with `artifact_digest_missing` and no unverified fallback SHALL exist

### Requirement: Usage board SHALL be local and keep unknown separate
The control plane SHALL serve `assistant.usage_board.v1` per bot per day with unknown entries counted separately, exportable as CSV or JSON, and SHALL NOT send telemetry off the host.

#### Scenario: Unknown cost
- **WHEN** a day has one usage entry with `cost_state: unknown`
- **THEN** that entry SHALL be excluded from `cost_minor` and counted in `cost_unknown_entries`

