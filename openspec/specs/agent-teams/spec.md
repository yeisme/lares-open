# agent-teams Specification

## Purpose
Define the behavioral contract and invariants for agent teams in Lares, covering Agent teams SHALL be authoritative control-plane state; Team dispatch SHALL enforce team policy before creating a Run; Subagents SHALL be depth-limited control-plane Runs; Agent state changes SHALL be streamed.
## Requirements
### Requirement: Agent teams SHALL be authoritative control-plane state
The control plane SHALL store Agent Teams with members, lead bot, policy and revision, and SHALL project them in `ui_snapshot.agent_teams` with live `usage.active_runs`.

#### Scenario: Team revision conflict
- **WHEN** a client patches a team with an If-Match revision that is not current
- **THEN** the control plane SHALL return 409 `revision_conflict`
- **AND** the team SHALL remain unchanged

#### Scenario: Lead cannot be removed
- **WHEN** a client removes the member that is the team lead
- **THEN** the control plane SHALL return 409 `lead_required`

### Requirement: Team dispatch SHALL enforce team policy before creating a Run
Dispatch SHALL require an Idempotency-Key and SHALL reject paused teams, approval tiers above the ceiling, full concurrency and exhausted budget before creating a Run.

#### Scenario: Paused team rejects dispatch
- **WHEN** a paused team receives a dispatch
- **THEN** the control plane SHALL return 409 `team_paused`
- **AND** already running team Runs SHALL be unaffected

#### Scenario: Dispatch replay
- **WHEN** the same Idempotency-Key is dispatched twice
- **THEN** the second call SHALL return the original Run without consuming budget

#### Scenario: Team Run completion does not complete the Goal
- **WHEN** a team Run reaches `completed`
- **THEN** the Goal status SHALL NOT become `completed` without completion evidence

### Requirement: Subagents SHALL be depth-limited control-plane Runs
The control plane SHALL spawn subagents as independent Runs linked by `parent_run_ref`, with `depth` bounded by `limits.max_subagent_depth`.

#### Scenario: Depth exceeded
- **WHEN** a client spawns a subagent from a Run whose depth already equals the limit
- **THEN** the control plane SHALL return 409 `subagent_depth_exceeded`

#### Scenario: Inactive parent
- **WHEN** the parent Run is terminal
- **THEN** the control plane SHALL return 409 `parent_run_not_active`

### Requirement: Agent state changes SHALL be streamed
The control plane SHALL emit `team.*`, `run.subagent_spawned`, `bot.state_changed` and `herdr.state_changed` events through `/v1/ui/events`, and SHALL serve per-run events at `/v1/runs/{ref}/events`.

#### Scenario: Run events include children
- **WHEN** a client reads `/v1/runs/{ref}/events` for a parent Run
- **THEN** the response SHALL include events correlated to the parent and its subagent Runs

