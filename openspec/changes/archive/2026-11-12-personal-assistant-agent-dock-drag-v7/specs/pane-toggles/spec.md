# Capability: pane-toggles

## ADDED Requirements

### Requirement: Toggles fixed at the thread header edges
On wide screens, the session-list toggle MUST sit at the left edge of the thread header, and the Agent workspace toggle at its right edge after a divider. Each toggle MUST stay in the same place whether its pane is open or collapsed. Only its icon and accessible name change. The list toggle MUST expose `aria-expanded`, and the workspace toggle MUST expose `aria-pressed`. The `[` and `]` keys MUST keep working.

The panes themselves MUST NOT carry their own collapse buttons. The welcome view, connector threads and the management view MUST show the list toggle in the same top-left position.

#### Scenario: Collapse the list
- **WHEN** the user collapses the session list with the left toggle
- **THEN** the list hides, and the same button, now 展开会话列表, is still at the left edge of the thread header

#### Scenario: Collapse the Agent workspace
- **WHEN** the user presses the right toggle
- **THEN** the Agent workspace hides, the button stays at the right edge with `aria-pressed=false`, and the top bar does not move
