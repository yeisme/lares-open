# scrollbars Specification

## Purpose
Define the behavioral contract and invariants for scrollbars in Lares, covering Thin themed scrollbars; Content does not jump.
## Requirements
### Requirement: Thin themed scrollbars
Scrollbars MUST be thin, with a transparent track and a neutral thumb from scrollbar tokens defined for both themes; the thumb MUST darken on hover. Colours MUST come from `@theme` tokens. In forced-colours mode the system colours MUST be used.

#### Scenario: Statistics page
- **WHEN** the statistics page is shown
- **THEN** its scroll container has `scrollbar-width: thin` and a transparent track

### Requirement: Content does not jump
Panes, panels and the shell content MUST reserve the scrollbar gutter so content does not shift when a scrollbar appears. Strips that hide their scrollbar MUST use the `scrollbar-none` utility and stay scrollable.

#### Scenario: Agent 工作区 body
- **WHEN** the Agent 工作区 is open
- **THEN** its scroll body has `scrollbar-gutter: stable`

