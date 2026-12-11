# Freeform panes

## ADDED Requirements

### Requirement: Pane layout SHALL be an immutable recursive binary tree

The layout SHALL use version 2 nodes, support arbitrary nesting, five drop zones, floating panes, tab ordering and active tabs. Every mutation SHALL return a new value, prune empty branches and clamp split ratios to 0.15 through 0.85.

#### Scenario: Closing the only tab prunes a branch

- WHEN a pane is closed from a split leaf
- THEN the empty leaf and its parent split SHALL be removed while another visible leaf remains.

### Requirement: Legacy layouts SHALL migrate without losing pane order

- WHEN a legacy PersistedPaneLayout is loaded
- THEN its tab order, split direction, secondary pane and ratio SHALL be represented in version 2 without host content.

#### Scenario: Legacy tab order survives migration

- WHEN a legacy layout has an ordered tab list and a bottom split
- THEN migration SHALL retain the tab order and represent the split in version 2.
