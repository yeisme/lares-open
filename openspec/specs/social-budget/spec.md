# social-budget Specification

## Purpose
Define the behavioral contract and invariants for social budget in Lares, covering Reserve before model call; Budget report; Live model is opt-in.
## Requirements
### Requirement: Reserve before model call
Before each responder call the control plane SHALL reserve the estimated units and SHALL settle the actual units on completion. If the reservation would exceed the bot daily limit or the space pool, the bot SHALL NOT answer and a system message 「<bot 名> 今日额度已用完」 with a `budget_blocked` block SHALL be posted.

#### Scenario: Over limit
- **WHEN** a mentioned bot has no remaining daily units
- **THEN** it SHALL NOT answer and the `budget_blocked` system message SHALL be posted

### Requirement: Budget report
`GET /v1/social/spaces/:space_ref/budget` SHALL return `{ day, pool: { total_units, spent_units, reserved_units }, bots: [{ bot_ref, limit_units, spent_units, reserved_units }] }`.

#### Scenario: After a turn
- **WHEN** a bot has answered
- **THEN** pool spent units SHALL be greater than zero and reserved units SHALL be zero

### Requirement: Live model is opt-in
The live responder SHALL be used only when `PA_SOCIAL_LIVE_LLM=1`; the default SHALL be the deterministic stub.

#### Scenario: Default
- **WHEN** the variable is unset
- **THEN** no model SHALL be called

