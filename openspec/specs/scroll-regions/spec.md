# scroll-regions Specification

## Purpose
Define the behavioral contract and invariants for scroll regions in Lares, covering Scroll regions are keyboard reachable; F6 cycles regions.
## Requirements
### Requirement: Scroll regions are keyboard reachable
Every main scroll container (Panel body, page content, side pane, Bots session list, Agent workspace, chat transcript, connector transcript) MUST be marked as a named scroll region. A region MUST set `tabindex=0` only when overflowing, provide `role=region` and `aria-label` when missing, show a token-based inset focus outline, and scroll via arrow keys, PageUp/PageDown, and Home/End.

#### Scenario: Region that does not overflow
- **WHEN** a region's content fits
- **THEN** it has no tab stop

### Requirement: F6 cycles regions
F6 MUST move focus to the next visible focusable region, and Shift+F6 to the previous one, wrapping at the ends. With a dialog open, cycling MUST stay inside the top dialog. When regions are nested, the current position MUST be the innermost region that contains focus. The keymap help MUST list F6.

#### Scenario: Cycle and scroll
- **WHEN** the user presses F6 on the Bots page until the transcript has focus, then presses End
- **THEN** each press focuses a different region with a visible outline, and End scrolls the transcript to the bottom

