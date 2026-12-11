# social-realtime Specification

## Purpose
Define the behavioral contract and invariants for social realtime in Lares, covering Refs-only change event.
## Requirements
### Requirement: Refs-only change event
After every successful social mutation the control plane SHALL emit exactly one event `social.changed` with correlation `{ owner_ref }` and data `{ topic, space_ref?, group_ref?, ref? }` where topic is one of `stage|group|space|genome|canvas|mission|market`. The event SHALL NOT contain message text or any content field.

#### Scenario: Group message posted
- **WHEN** a human posts a group message
- **THEN** one `social.changed` event with topic `group`, the group and space refs SHALL be emitted and the event SHALL NOT contain the message text

#### Scenario: Read request
- **WHEN** a client issues a GET request
- **THEN** no `social.changed` event SHALL be emitted

