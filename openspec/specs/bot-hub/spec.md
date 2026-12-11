# bot-hub Specification

## Purpose
Define the behavioral contract and invariants for bot hub in Lares, covering Control plane SHALL own bot creation and editing; Conversations SHALL be stored by the control plane; Bot replies SHALL NOT imply completion.
## Requirements
### Requirement: Control plane SHALL own bot creation and editing
The control plane SHALL create bots through `POST /v1/bots` with a required Idempotency-Key and SHALL allow edits through `PATCH /v1/bots/{ref}` only for bots declared `editable`, guarded by If-Match revision.

#### Scenario: Create a bot with a job
- **WHEN** a client posts `{ display_name, job }` with a new Idempotency-Key
- **THEN** the control plane SHALL return 201 with an editable bot of authority `product_run_facade`
- **AND** it SHALL emit `bot.created`

#### Scenario: External session bot cannot be edited
- **WHEN** a client patches a bot whose `editable` is false
- **THEN** the control plane SHALL return 409 `permission_denied` and SHALL NOT change the bot

#### Scenario: Stale revision
- **WHEN** If-Match does not equal the bot revision
- **THEN** the control plane SHALL return 409 `revision_conflict`

### Requirement: Conversations SHALL be stored by the control plane
The control plane SHALL store bot chat and team group chat messages as `assistant.chat_message.v1` with a monotonic per-thread `seq`, and SHALL emit `chat.message_posted` for every stored message.

#### Scenario: Busy bot rejects message without storing it
- **WHEN** a client posts a message to a bot whose `live_owner_state` is `busy`
- **THEN** the control plane SHALL return 409 `permission_denied`
- **AND** the transcript SHALL NOT contain the rejected message

#### Scenario: Idempotent replay does not duplicate messages
- **WHEN** the same Idempotency-Key and payload is posted twice
- **THEN** the transcript SHALL contain the message once

#### Scenario: Paused team rejects group message
- **WHEN** a client posts to a paused team's group chat
- **THEN** the control plane SHALL return 409 `team_paused` and SHALL NOT store the message

### Requirement: Bot replies SHALL NOT imply completion
A bot text reply or a user message reaching `delivered` SHALL NOT change any Run or Goal status.

#### Scenario: Fake reply leaves run state untouched
- **WHEN** the fake adapter posts a bot reply after a user message
- **THEN** the related Runs and Goals SHALL keep their previous status

