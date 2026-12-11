# group-auto-router Specification

## Purpose
Define the behavioral contract and invariants for group auto router in Lares, covering Auto mode may pass.
## Requirements
### Requirement: Auto mode may pass
A group in mode `auto` SHALL route a human message without @mention through a `chooser` that selects 0 to 4 members from code-built candidates. Explicit @mentions SHALL always win. The choice SHALL be recorded as a `router_pick` block `{ picked_by, bot_refs, reason }`. The router SHALL NOT grant any permission and SHALL ignore refs outside the candidates.

#### Scenario: Role match
- **WHEN** the text matches a member's role keywords
- **THEN** at most four matching members SHALL answer and each reply SHALL carry the `router_pick` block

#### Scenario: Nobody picked
- **WHEN** the chooser selects no member
- **THEN** no bot SHALL answer and a system message 「没有成员接这条」 SHALL be posted

#### Scenario: Explicit mention
- **WHEN** the text contains an @mention of a member
- **THEN** that member SHALL answer regardless of the chooser

#### Scenario: Unknown mode
- **WHEN** a mode outside the supported set is submitted
- **THEN** the response SHALL be 400

