# bot-appearance Specification

## Purpose
Define the behavioral contract and invariants for bot appearance in Lares, covering Appearance writes SHALL be validated strictly.
## Requirements
### Requirement: Appearance writes SHALL be validated strictly
The control plane SHALL accept `appearance` on `PATCH /v1/bots/{ref}` only when every field is a known enum or an in-range number, the action/track/key counts are within limits, bindings name a preset or an own action, and the serialized size is at most 16KB.

#### Scenario: Unknown head shape
- **WHEN** a client sends `appearance.body.head = "dragon"`
- **THEN** the response SHALL be `400 invalid_argument` and the bot revision SHALL NOT change

#### Scenario: Valid appearance
- **WHEN** a client sends a valid appearance with the current revision in `If-Match`
- **THEN** the bot revision SHALL increase by one and a `bot.updated` event SHALL list `appearance` in `changed`

#### Scenario: No-op write
- **WHEN** the submitted appearance equals the stored one after normalization
- **THEN** the revision SHALL NOT change and no event SHALL be emitted

