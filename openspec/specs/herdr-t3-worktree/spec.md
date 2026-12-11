# herdr-t3-worktree Specification

## Purpose
Define the behavioral contract and invariants for herdr t3 worktree in Lares, covering Herdr Core runtime SHALL orchestrate persistent agent terminals and subagent trees; Subagent approval requests SHALL bubble to parent threads and support decline-with-feedback; Worktree leases SHALL enforce one writer per worktree and capture hidden-ref checkpoints; Attention triage SHALL support T3-style Settle and Snooze with Herdr label sync.
## Requirements
### Requirement: Herdr Core runtime SHALL orchestrate persistent agent terminals and subagent trees
The control plane SHALL expose `rt_herdr_core` in `/v1/runtimes`, list controlled templates at `GET /v1/herdr/templates`, ingest Herdr lifecycle events at `POST /v1/herdr/events`, and support steering (`POST /v1/runs/{ref}/steer`) and waiting (`POST /v1/runs/{ref}/wait`).

#### Scenario: Herdr socket failure is isolated from ProductRun truth
- **WHEN** the Herdr Core socket is unreachable or disconnects during an active Run
- **THEN** the control plane SHALL mark the pane/runtime as `observability_disconnected` and emit `herdr.observability_disconnected`
- **AND** the `ProductRun` status SHALL NOT become `failed` or trigger a duplicate spawn

#### Scenario: Sequence gap triggers events_lost recovery
- **WHEN** a Herdr event arrives with a non-monotonic sequence gap or a `missed` notification
- **THEN** the control plane SHALL mark the pane `events_lost` and emit `herdr.events_lost`

#### Scenario: Steer active run
- **WHEN** a client posts to `/v1/runs/{ref}/steer` with an `Idempotency-Key` and message for an active Run
- **THEN** the control plane SHALL forward the steering instruction to the underlying runtime terminal and emit `run.steered`

### Requirement: Subagent approval requests SHALL bubble to parent threads and support decline-with-feedback
When a subagent Run requests approval or becomes blocked, the control plane SHALL record parent/team linkage and allow inline approval or decline with steering feedback.

#### Scenario: Decline approval with feedback steers the agent instead of failing
- **WHEN** a client posts `{ "decision": "denied", "feedback": "narrow scope to src/core.ts" }` to `/v1/approvals/{ref}`
- **THEN** the control plane SHALL mark the approval `denied`, steer the Run with the feedback, and keep the Run in `running` status

### Requirement: Worktree leases SHALL enforce one writer per worktree and capture hidden-ref checkpoints
The control plane SHALL manage `assistant.worktree_lease.v1` leases and `assistant.checkpoint.v1` hidden Git ref checkpoints without polluting branch commit history.

#### Scenario: Second writer on the same worktree is rejected
- **WHEN** a write Run attempts to acquire a worktree lease that already has an active `active_writer_run_ref`
- **THEN** the control plane SHALL reject the request with 409 `worktree_lease_conflict`

#### Scenario: Hidden ref checkpoint captures workspace state and diff without branch commits
- **WHEN** a checkpoint is created for a Run via `POST /v1/runs/{ref}/checkpoints`
- **THEN** the control plane SHALL write `refs/pa/checkpoints/<run_ref>/<seq>`, record attributed diff stats, and leave the branch `HEAD` commit unchanged

#### Scenario: Worktree cleanup protects unmerged commits and dirty files
- **WHEN** `POST /v1/worktrees/{ref}/cleanup` is called on a worktree with `ahead_count > 0` or uncommitted dirty files
- **THEN** the control plane SHALL reject the cleanup with 409 `worktree_unmerged` or `worktree_dirty` and preserve the branch

### Requirement: Attention triage SHALL support T3-style Settle and Snooze with Herdr label sync
The control plane SHALL compute `needs_you` triage items and allow settling (`POST /v1/triage/{kind}/{ref}/settle`) and snoozing (`POST /v1/triage/{kind}/{ref}/snooze`) with bidirectional `hc label` synchronization.

#### Scenario: Settled item wakes on new turn or blocker
- **WHEN** a settled Run or Herdr pane advances its `turn_seq` or enters `blocked` / `waiting_approval`
- **THEN** the control plane SHALL clear `settled_at`, set `needs_you = true`, and emit `attention.unsettled`

### Requirement: Agent Team playbooks, structured handoffs, AI-Native CLI, and Compact MCP SHALL share one canonical contract
The control plane SHALL expose multi-stage collaboration playbooks (`GET /v1/teams/playbooks`), run delegation trees (`GET /v1/runs/{ref}/tree`), stage handoff packets (`POST /v1/runs/{ref}/handoff`), an AI-Native CLI (`pa`) supporting all 5 output modes (`summary`, `--agent`, `--json`, `--events`, `--explain`), and a Compact MCP server (`pa.search` + `pa.execute` + readable `pa://*` resources).

#### Scenario: Stage handoff records packet and spawns next stage subagent
- **WHEN** a client calls `POST /v1/runs/{ref}/handoff` or `pa.execute` (`subagent.handoff`) with `spawn_next: true` and an `Idempotency-Key`
- **THEN** the control plane SHALL persist `assistant.team_handoff.v1`, emit `run.handoff_created`, and spawn the next stage subagent within depth <= 2

#### Scenario: Connected MCP client discovers and executes actions without local CLI
- **WHEN** a connected MCP client calls `resources/read` on `pa://action-catalog` or `tools/call` on `pa.search` and `pa.execute`
- **THEN** the MCP server SHALL return action cards with `digest_sha256_16` and execute mutating actions idempotently without requiring a local CLI installation

