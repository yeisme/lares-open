# agent-cockpit Specification

## Purpose
Define the behavioral contract and invariants for agent cockpit in Lares, covering The cockpit SHALL isolate threads and only project correlated events; Cockpit motion SHALL be bounded and respect reduced motion; Autonomy levels SHALL never auto-approve; Checkpoint restore SHALL use the server confirmation digest.
## Requirements
### Requirement: The cockpit SHALL isolate threads and only project correlated events
The web client SHALL expose `#/cockpit/:thread?` for `team:<ref>` and `bot:<ref>` threads, SHALL materialize only the active thread's projection, and SHALL drop events that carry neither an in-scope run_ref nor the thread's team_ref.

#### Scenario: Uncorrelated event
- **WHEN** an assistant event without run or team correlation arrives while a cockpit thread is active
- **THEN** the cockpit timeline SHALL NOT gain a frame for it

#### Scenario: Freshly spawned child
- **WHEN** a `run.subagent_spawned` event names a child run not yet in the snapshot
- **THEN** later events correlated to that child SHALL be projected into the same thread

#### Scenario: No thread in the address
- **WHEN** the user opens `#/cockpit` without a thread key
- **THEN** the client SHALL land on the thread with the most active runs and rewrite the address to it

### Requirement: Cockpit motion SHALL be bounded and respect reduced motion
Every node activity and capsule flight SHALL carry a deadline after which it is cleared, and reduced-motion preference SHALL disable flights and ambient breathing while keeping state text visible.

#### Scenario: Events stop mid-animation
- **WHEN** no further events arrive after a step started
- **THEN** the node activity SHALL be cleared once its deadline passes

#### Scenario: Reduced motion
- **WHEN** the user prefers reduced motion
- **THEN** the ambient glow SHALL NOT animate and the topology SHALL remain operable

### Requirement: Autonomy levels SHALL never auto-approve
The autonomy slider SHALL only decide which approvals prompt in the center card, and approvals with an unknown or Tier ≥ 2 risk SHALL prompt at every level.

#### Scenario: Full autonomy with an untiered approval
- **WHEN** the autonomy level is `full` and a pending run approval carries no tier
- **THEN** the center approval card SHALL be shown and nothing SHALL be decided without the user

### Requirement: Checkpoint restore SHALL use the server confirmation digest
The timeline SHALL request a restore without a digest first, show the server's notice when it answers `needs_confirmation`, and send the returned `confirmDigest` only after explicit user confirmation.

#### Scenario: Two-step restore
- **WHEN** the user clicks restore on a checkpoint
- **THEN** the server notice SHALL be shown with a confirm action and no restore SHALL be applied until the user confirms

### Requirement: Modules without a control-plane contract SHALL fail closed
Observer goals, hypotheses and emotional risk, and sandbox-arena merge SHALL provide data only in `?mode=mock`; outside mock mode they SHALL render an explicit "未接入" state, and a guest view SHALL hide every write and takeover control.

#### Scenario: Live mode
- **WHEN** the cockpit runs without `?mode=mock`
- **THEN** observer extras and arena strategies SHALL report `unwired` and no demo data SHALL be rendered

#### Scenario: Guest view
- **WHEN** the cockpit is opened with `?view=guest`
- **THEN** the autonomy slider, mute, approval card, takeover bar, restore and merge controls SHALL NOT be rendered

