# approval-hardening Specification

## Purpose
Define the behavioral contract and invariants for approval hardening in Lares, covering Intent approval SHALL require a pending status; Tier 2 approval SHALL be persisted before execution; MCP and CLI Tier 2 approvals SHALL require caller-supplied guards; Failed execution SHALL be terminal.
## Requirements
### Requirement: Intent approval SHALL require a pending status
The control plane SHALL accept an approve or reject decision on an ActionIntent only while it is `awaiting_approval` (or the persisted intermediate `approved` state, for resume).

#### Scenario: Non-pending intent
- **WHEN** a client approves an intent that is failed, expired, cancelled, succeeded, executing, unknown or reconcile_required with a matching revision and digest
- **THEN** the control plane SHALL return 409 `intent_not_pending` with `retryable: false`
- **AND** the intent SHALL remain unchanged

### Requirement: Tier 2 approval SHALL be persisted before execution
The control plane SHALL persist an `approved` intermediate state with a single `receipt_ref` before executing, then record `succeeded`, or `failed` with `execution_error_code` on failure.

#### Scenario: Execution callback throws
- **WHEN** the post-approval execution throws
- **THEN** the intent SHALL be `failed` with an error code, the Approval SHALL remain pending and the intent SHALL stay failed

### Requirement: MCP and CLI Tier 2 approvals SHALL require caller-supplied guards
MCP `approval.decide` and CLI `approval decide` SHALL NOT fill `payload_digest` or `intent_revision` themselves. `approval.preview` / `approval preview` SHALL expose them read-only. Only an interactive CLI TTY MAY fill them after the human confirms the printed preview with `y`.

#### Scenario: Missing guards
- **WHEN** an MCP or non-interactive CLI caller approves a Tier 2 approval without both guards
- **THEN** the control plane SHALL return 412 `guard_required` with the preview in details and SHALL NOT change any state

#### Scenario: Stale digest
- **WHEN** the caller supplies a digest that does not match
- **THEN** the control plane SHALL return 409 `approval_digest_mismatch`

### Requirement: Failed execution SHALL be terminal
An intent whose post-approval execution failed SHALL be `failed` with `execution_error_code` and SHALL NOT be re-approved; resume from `approved` SHALL happen at most once and executors SHALL receive `receipt_ref` as idempotency key. The throwing execution step SHALL run before approval/run mutation or notification, and post-execution narration failures SHALL NOT undo an executed approval.

#### Scenario: Re-approving a failed intent
- **WHEN** a client approves an intent whose execution failed
- **THEN** the control plane SHALL return 409 and the intent SHALL remain `failed`

### Requirement: Credential proxy SHALL pin resolved addresses
The credential proxy SHALL resolve the hostname, reject if any resolved address is blocked (including addresses embedding a private IPv4), connect to the pinned address with the original Host and SNI, and re-validate every redirect hop, forwarding only a safe header set across hosts.

#### Scenario: DNS rebinding
- **WHEN** an allowlisted hostname resolves to a private, loopback, CGNAT, link-local, ULA, multicast, NAT64/6to4-embedded or IPv4-mapped address
- **THEN** the proxy SHALL deny the request without connecting

