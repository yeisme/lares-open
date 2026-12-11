# outbox-handoff Specification

## Purpose
Define the behavioral contract and invariants for outbox handoff in Lares, covering Handoff never claims delivery; Handoff ends when the message lands or after 2.5 s.
## Requirements
### Requirement: Handoff never claims delivery
When the control plane accepts a send, the outbox item MUST move to the `handoff` state rather than vanishing. A handoff row MUST be `aria-hidden` and MUST NOT carry any sending, sent or delivered wording. It is a visual placeholder only, and the snapshot message stays the only readable record. Uncertain or failed sends MUST keep their existing states. In particular, an unknown outcome MUST still offer 去核对 and no ordinary retry.

#### Scenario: Screen reader view
- **WHEN** a send succeeds and the handoff row is showing
- **THEN** the row is `aria-hidden="true"` and no status region announces it

### Requirement: Handoff ends when the message lands or after 2.5 s
A handoff item MUST be removed as soon as the snapshot contains a message from the user with the same trimmed body, at most 30 s older than the send. The removal MUST fade out over the base duration, or happen at once with reduced motion. If no message matches, the item MUST be removed after 2.5 s. A message that newly arrives in the open conversation MUST play `animate-bubble-in` once. Messages already present when the conversation opened MUST NOT animate.

#### Scenario: Message lands
- **WHEN** the user sends 动效交接测试 and the snapshot refreshes
- **THEN** the outbox is empty, the transcript shows that text exactly once, and that message is marked `data-arrived`

#### Scenario: Snapshot is late
- **WHEN** no matching message arrives
- **THEN** the handoff item is gone 2.5 s after the send succeeded

