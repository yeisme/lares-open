# shell-notices Specification

## Purpose
Define the behavioral contract and invariants for shell notices in Lares, covering Thin recovery strip; Grouped top-bar controls.
## Requirements
### Requirement: Thin recovery strip
The sync recovery notice (events lost, re-sync needed) MUST render as a single-line strip no taller than 36px. The strip holds an icon, the reason and message (truncated, full text in the tooltip), and a 立即重同步 button. It MUST keep `role=alert`.

#### Scenario: Events lost
- **WHEN** the event stream reports lost events
- **THEN** a single-line strip appears under the top bar with 立即重同步, and the page content moves down by no more than the strip height

### Requirement: Grouped top-bar controls
The controls on the right of the top bar MUST be visually grouped with thin dividers: status, mock, lock and notifications, appearance, and commands and menu. A divider MUST be hidden at widths where the controls on either side of it are hidden.

#### Scenario: Wide screen
- **WHEN** the viewport is 1440px wide
- **THEN** at least two dividers separate the groups

