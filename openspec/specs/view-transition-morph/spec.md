# view-transition-morph Specification

## Purpose
Define the behavioral contract and invariants for view transition morph in Lares, covering Ball and bar morph; Pane width transitions keep the top bar still.
## Requirements
### Requirement: Ball and bar morph
Opening and closing the Agent input bar (by click, ⌘J or Esc) MUST run inside a View Transition when the browser supports it and motion is not reduced. The ball and the bar MUST share the transition name `agent-bubble`. When a transition runs, the bar MUST NOT also play its fallback entrance animation.

#### Scenario: Open the bar
- **WHEN** the user clicks the Agent ball
- **THEN** exactly one View Transition starts, and the bar has no `animate-rise` class

### Requirement: Pane width transitions keep the top bar still
Toggling the Bots list (`[`) and the Agent workspace (`]`) MUST run inside a View Transition. The panes MUST carry the names `bots-list`, `bots-thread` and `side-pane`. The root snapshot MUST NOT animate. The shell top bar MUST keep its exact position and size during and after the transition.

#### Scenario: Collapse the list mid-transition
- **WHEN** the user presses `[` and the top bar is measured 80 ms later
- **THEN** its bounding box equals the box before the toggle

