# runtime-todo-connectors Specification

## Purpose
Define the behavioral contract and invariants for runtime todo connectors in Lares, covering Runtime registry SHALL report honest state and only real commands; Todos SHALL use optimistic concurrency and never self-complete; Todos SHALL accept an optional in-column rank; Connectors SHALL be read-only projections without credentials.
## Requirements
### Requirement: Runtime registry SHALL report honest state and only real commands
The control plane SHALL list every runtime driver with an explicit state, and a thread's command list SHALL contain only control-plane commands plus commands of its runtime while that runtime declares them.

#### Scenario: Codex not enabled
- **WHEN** `PA_RUNTIME_CODEX` is not `1`
- **THEN** `rt_codex` SHALL be `disabled` or `not_installed` with no `available_commands`
- **AND** no `codex app-server` process SHALL be started

#### Scenario: Danger command without confirmation
- **WHEN** a client posts `/stop-all` without the server-issued `confirm_digest`
- **THEN** the control plane SHALL answer `needs_confirmation` with a digest and SHALL NOT stop any run

### Requirement: Todos SHALL use optimistic concurrency and never self-complete
Todo creation and dispatch SHALL require an Idempotency-Key, edits and deletion SHALL require If-Match, and run outcomes SHALL never set a todo to `done`.

#### Scenario: Stale edit
- **WHEN** a PATCH carries an If-Match that differs from the current revision
- **THEN** the control plane SHALL answer 409 `revision_conflict`

#### Scenario: Dispatched run completes
- **WHEN** the run linked to a todo reaches `completed`
- **THEN** the todo SHALL stay `doing` with `review_needed = true` and its Goal SHALL stay unchanged

### Requirement: Todos SHALL accept an optional in-column rank
A todo MAY carry a finite numeric `rank` used only for manual ordering inside a board column; create and PATCH SHALL reject non-finite or out-of-range values with 400 `invalid_argument`, and PATCH with `rank: null` SHALL clear it. Rank SHALL NOT change status, assignee or Goal state.

#### Scenario: Invalid rank
- **WHEN** a PATCH carries `rank: "first"`
- **THEN** the control plane SHALL answer 400 `invalid_argument` and the todo SHALL be unchanged

### Requirement: Connectors SHALL be read-only projections without credentials
The control plane SHALL derive connector state from local read-only probes and SHALL NOT hold platform credentials or send through real platforms.

#### Scenario: Hermes gateway state missing
- **WHEN** `gateway_state.json` is missing or unreadable
- **THEN** the Feishu connector SHALL be `unknown` with `setup_hint = hermes gateway setup`

#### Scenario: Fake inbound todo
- **WHEN** the fake connector receives a simulated inbound message starting with `待办：`
- **THEN** the control plane SHALL create one todo with `source = connector`, idempotent by key

