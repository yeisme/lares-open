# pane-toggles Specification

## Purpose
Define the behavioral contract and invariants for pane toggles in Lares, covering Toggles fixed at the thread header edges.
## Requirements
### Requirement: Toggles fixed at the thread header edges
On wide screens, the session-list toggle (`aria-expanded`) MUST stay fixed at the thread header's left edge and the Agent workspace toggle (`aria-pressed`) at its right edge after a divider, changing only icon and accessible name across open/collapsed states while keeping `[` and `]` shortcuts active. Panes MUST NOT host separate collapse buttons; welcome, connector, and management views MUST keep the list toggle top-left.

#### Scenario: Collapse the list
- **WHEN** the user collapses the session list with the left toggle
- **THEN** the list hides, and the same button, now 展开会话列表, is still at the left edge of the thread header

#### Scenario: Collapse the Agent workspace
- **WHEN** the user presses the right toggle
- **THEN** the Agent workspace hides, the button stays at the right edge with `aria-pressed=false`, and the top bar does not move

