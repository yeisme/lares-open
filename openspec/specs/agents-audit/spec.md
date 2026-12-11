# agents-audit Specification

## Purpose
Define the behavioral contract and invariants for agents audit in Lares, covering Control plane SHALL record who dispatched each run; Control plane SHALL let humans decide proposals safely; Control plane SHALL expose a redacted owner-scoped audit log; Todos SHALL carry validated tags.
## Requirements
### Requirement: Control plane SHALL record who dispatched each run
The control plane SHALL write `dispatched_by` at spawn time for team, todo, subagent, user and schedule dispatch paths, SHALL project `bot_ref`, `runtime_ref`, `runtime_kind` and `template_name` on runs, and SHALL omit `dispatched_by` rather than guess when the source is unknown.

#### Scenario: Subagent spawned by a bot lead run
- **WHEN** a lead run whose `bot_ref` is `bot_research_lead` spawns a subagent run
- **THEN** the subagent run SHALL carry `dispatched_by = {kind: 'bot', ref: 'bot_research_lead'}`

#### Scenario: Todo dispatch
- **WHEN** a todo is dispatched to a bot
- **THEN** the created run SHALL carry `spawned_by = 'todo_dispatch'` and `dispatched_by = {kind: 'todo', ref: <todo_ref>}`

### Requirement: Control plane SHALL let humans decide proposals safely
The control plane SHALL expose `assistant.proposal.v1` through `GET /v1/proposals` and `POST /v1/proposals/{ref}/decision`, requiring `Idempotency-Key` and `If-Match`, and SHALL only transition `pending` proposals.

#### Scenario: Reject without reason
- **WHEN** a decision `{kind: 'reject'}` has no reason
- **THEN** the control plane SHALL answer 400 `invalid_argument` and keep the proposal pending

#### Scenario: Stale revision
- **WHEN** `If-Match` does not equal the current revision
- **THEN** the control plane SHALL answer 409 `revision_conflict`

#### Scenario: Unknown proposal
- **WHEN** a proposal is `reconcile_required`
- **THEN** any decision SHALL answer 409 `reconcile_required` with recovery `reconcile`

#### Scenario: Idempotent replay
- **WHEN** the same `Idempotency-Key` is sent with the same payload
- **THEN** the control plane SHALL return the original proposal with `replayed: true`
- **AND** a different payload with that key SHALL answer 409 `idempotency_conflict`

#### Scenario: Accepting does not complete goals
- **WHEN** a proposal is accepted
- **THEN** the linked run SHALL receive steer text and its status and goal status SHALL stay unchanged

### Requirement: Control plane SHALL expose a redacted owner-scoped audit log
The control plane SHALL project domain events into `assistant.audit_entry.v1` through `GET /v1/audit` with cursor pagination and filters, SHALL only include the caller's events, and SHALL redact sensitive detail values as `[redacted]`.

#### Scenario: Filter by actor and type prefix
- **WHEN** a client requests `GET /v1/audit?actor=user&type=proposal`
- **THEN** only user-authored `proposal.*` entries SHALL be returned in descending seq order

#### Scenario: Cross-owner isolation
- **WHEN** another owner requests the audit log
- **THEN** none of the first owner's entries SHALL be returned

### Requirement: Todos SHALL carry validated tags
The control plane SHALL store `tags` on todos with at most 8 entries of 1-24 characters without whitespace or commas, de-duplicated case-insensitively, and SHALL filter `GET /v1/todos?tag=` case-insensitively.

#### Scenario: Too many tags
- **WHEN** a todo is created with 9 tags
- **THEN** the control plane SHALL answer 400 `invalid_argument`

