# Capability: space-and-group-ui

## ADDED Requirements

### Requirement: Space switcher isolates state
The client SHALL provide a top-left space switcher listing spaces from `GET /v1/social/spaces`. Switching MUST drop the previous space's in-memory state and resubscribe with the new `space_ref`. Cache keys MUST include `space_ref`. Each space SHALL use its own roster, groups, skin and budget pool.

#### Scenario: Instant switch
- **WHEN** the user switches from company to family
- **THEN** the roster, groups and skin are those of family and no company Bot remains visible

#### Scenario: Family privacy label
- **WHEN** a family memory item is `personal`
- **THEN** it is labelled "仅本人" with a lock shape, and it never appears in company or town panels

#### Scenario: Space menu keyboard
- **WHEN** the switcher has focus and ArrowDown then Enter are pressed
- **THEN** the next space is selected and focus returns to the trigger

### Requirement: Space skins and panels
Each space SHALL show its panels: company (OKR tree, token P&L, SOP pipeline), family (fridge notes, care calendar, privacy tiers), town (bounty board). Skins MUST change semantic variables only.

#### Scenario: Bounty bid length
- **WHEN** a workshop bid exceeds 100 characters
- **THEN** the bid cannot be submitted and the counter shows the overflow

### Requirement: Ritual chips and whisper rail
The group composer SHALL turn `/standup`, `/split`, `/debate`, `/handoff`, `/whisper` and `/hire` into semantic chips with completion. `/whisper @A` MUST open a right-side private rail marked "仅你与 A 可见". Whisper drafts MUST NOT be written to Web Storage.

#### Scenario: Debate chip
- **WHEN** the user completes `/debate 定价 @A @B`
- **THEN** a message is posted to `/v1/social/groups/:group_ref/messages` and A and B appear at the roundtable

#### Scenario: Hire opens drawer
- **WHEN** `/hire` is submitted in a group
- **THEN** the market drawer opens inside the group view

### Requirement: Breaker banner and ruling
The client SHALL show the automatic turn count as "n/4" (or the configured cap) from the orchestration endpoint. When the state is suspended the client MUST show a breaker banner and a decision card, and MUST NOT display any bot turn beyond the cap. A ruling SHALL be submitted to `POST /v1/social/groups/:group_ref/rulings`.

#### Scenario: Fifth turn never appears
- **WHEN** four consecutive bot turns have occurred without a human message
- **THEN** the banner and decision card are shown and no fifth bot turn is rendered

#### Scenario: Ruling conflict
- **WHEN** the ruling request returns 409
- **THEN** the client refetches orchestration and does not retry automatically

### Requirement: Serendipity and off-duty
The client SHALL let the user set the daily serendipity budget to 0 in one click. With budget 0 the stage MUST NOT show a coffee-machine encounter and no Watercooler Spark Card SHALL be shown. A Bot over budget SHALL appear as `off_duty` with an overtime request card.

#### Scenario: Serendipity off
- **WHEN** the daily serendipity budget is 0
- **THEN** the serendipity count shown is 0 and no spark card is in the brief

#### Scenario: Overtime request
- **WHEN** a Bot reaches its daily budget
- **THEN** it is in the lounge as `off_duty` and an overtime request card offers approve or keep off duty
