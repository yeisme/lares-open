# Capability: scroll-regions

## ADDED Requirements

### Requirement: Scroll regions are keyboard reachable
Every main scroll container MUST be marked as a named scroll region: the Panel body, page content, the side pane, the Bots session list, the Agent workspace, the chat transcript and the connector transcript.

A region MUST be focusable (`tabindex=0`) only while its content overflows. Where a region's element lacks a role or label, it MUST be given `role=region` and an `aria-label` with its name. A focused region MUST show a visible inset outline that uses theme tokens. It MUST scroll with the arrow keys, PageUp/PageDown and Home/End.

#### Scenario: Region that does not overflow
- **WHEN** a region's content fits
- **THEN** it has no tab stop

### Requirement: F6 cycles regions
F6 MUST move focus to the next visible focusable region, and Shift+F6 to the previous one, wrapping at the ends. With a dialog open, cycling MUST stay inside the top dialog. When regions are nested, the current position MUST be the innermost region that contains focus. The keymap help MUST list F6.

#### Scenario: Cycle and scroll
- **WHEN** the user presses F6 on the Bots page until the transcript has focus, then presses End
- **THEN** each press focuses a different region with a visible outline, and End scrolls the transcript to the bottom
