# Capability: group-orchestration

## ADDED Requirements

### Requirement: Four-turn breaker
The control plane SHALL count consecutive bot-to-bot turns without a human message and SHALL suspend the group when the count reaches `max_auto_turns` (default 4, configurable 1 to 6). The enqueue path SHALL refuse any further bot turn while suspended.

#### Scenario: Cap reached
- **WHEN** four consecutive bot turns occur without a human message
- **THEN** the state SHALL be `suspended_for_ruling`, the Lead SHALL emit a DecisionMatrixBlock and `group.breaker_tripped` SHALL be emitted
- **AND** no fifth background turn SHALL be enqueued

#### Scenario: Human resets
- **WHEN** a human posts while the group is active
- **THEN** the consecutive count SHALL reset to 0

#### Scenario: Ruling resumes
- **WHEN** the human submits a ruling
- **THEN** the Lead SHALL close the discussion and the state SHALL leave `suspended_for_ruling`

#### Scenario: Cap out of range
- **WHEN** a client sets `max_auto_turns` to 7
- **THEN** the control plane SHALL return 400 `invalid_argument`

### Requirement: Floor lock and modes
The control plane SHALL support `lead_moderated`, `round_robin` and `free_mention` and SHALL allow only one floor holder at a time.

#### Scenario: Concurrent speakers
- **WHEN** two bots request the floor simultaneously in a lead_moderated group
- **THEN** only the one named by the Lead SHALL receive it

### Requirement: Six rituals
The control plane SHALL implement `/standup`, `/split`, `/debate`, `/handoff`, `/whisper` and `/hire`. `/debate` SHALL give 2 to 3 bots one shared context snapshot. `/whisper` messages SHALL be visible only to the participants. `/hire` SHALL NOT install anything.

#### Scenario: Debate snapshot
- **WHEN** `/debate topic @A @B` is posted
- **THEN** A and B SHALL receive the same context snapshot and the Lead SHALL post a summary table

#### Scenario: Whisper privacy
- **WHEN** a whisper is posted to A
- **THEN** other members' transcript reads SHALL NOT include it

### Requirement: Serendipity guard
Serendipity SHALL run only when the space has remaining daily budget and two complementary bots are idle, and SHALL produce at most one Watercooler Spark Card placed in the brief. It SHALL NOT push notifications or post group messages.

#### Scenario: Budget zero
- **WHEN** `daily_serendipity_budget_units` is 0 and tick is called
- **THEN** the response SHALL report 0 produced, the ledger SHALL be unchanged and no bot SHALL change to a serendipity state

#### Scenario: Default budget
- **WHEN** budget is 1 and two bots are idle
- **THEN** one spark SHALL be produced and a second tick the same day SHALL produce none
