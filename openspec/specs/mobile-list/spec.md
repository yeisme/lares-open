# mobile-list Specification

## Purpose
Define the behavioral contract and invariants for mobile list in Lares, covering One chip row on small screens; Pull-down search; Bottom navigation active mark.
## Requirements
### Requirement: One chip row on small screens
Below 820 px, the session filters and session kinds MUST share one horizontally scrolling row that does not wrap, and the active chip MUST scroll into view.

#### Scenario: 390 wide
- **WHEN** the Bots list opens at 390 px wide
- **THEN** the filter row is at most 40 px tall and the first conversation starts within 300 px of the top

### Requirement: Pull-down search
Below 820 px, the search field MUST sit at the top of the list and start scrolled out of view, unless the field has text. A 搜索 button MUST scroll it back and focus it.

#### Scenario: Reveal search
- **WHEN** the user taps 搜索
- **THEN** the search field scrolls into view and receives focus

### Requirement: Bottom navigation active mark
The bottom navigation MUST mark the active scene with a neutral underline, in addition to its background, and MUST show the attention dot on 调度台 when items need the user.

#### Scenario: On Bots
- **WHEN** the current route is /bots
- **THEN** `bottom-nav-indicator` is visible under 会话

