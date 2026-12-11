# flip-list Specification

## Purpose
Define the behavioral contract and invariants for flip list in Lares, covering Session rows slide to their new order; Micro-interactions use the fast step.
## Requirements
### Requirement: Session rows slide to their new order
When the order of the Bots session sidebar changes (pin, unpin or activity), rows that moved by 1 px or more MUST animate from their old position to the new one over the base duration. Rows that are new MUST fade in. Positions MUST be measured relative to the list, so scrolling between renders does not count as a move. The first render and reduced motion MUST NOT animate.

#### Scenario: Pin the last row
- **WHEN** the user pins the last session row
- **THEN** it becomes the first row, and the moved rows animate their transform

### Requirement: Micro-interactions use the fast step
The following MUST give visible press feedback within the fast duration: the send button, the Agent ball and toggle knobs. On send, the send arrow MUST play a single lift animation. A newly added attachment chip MUST pop in once. With reduced motion, all of these MUST settle immediately.

#### Scenario: Send
- **WHEN** the user clicks send
- **THEN** the send icon carries `animate-send-lift`

