# unified-select Specification

## Purpose
Define the behavioral contract and invariants for unified select in Lares, covering One select component; Short dispatch picker options.
## Requirements
### Requirement: One select component
Page selects MUST use the ui-kit `Select`. It MUST remain a native `<select>`, with `appearance: none`, one shared chevron, and the variants `pill`, `field` and `ghost`. Testids and ARIA attributes MUST stay on the `<select>` element.

#### Scenario: Dispatch page
- **WHEN** the dispatch page renders
- **THEN** every select in `main` sits inside a `data-select-variant` wrapper and has computed `appearance: none`

### Requirement: Short dispatch picker options
Each dispatch Bot option MUST show the Bot name and exactly one state in brackets: the block reason, 在跑 n, 排队 n or 空闲. The full counts MUST move into `title`. Once a Bot is selected, its avatar MUST appear as the leading decoration.

#### Scenario: Picking a Bot
- **WHEN** a Bot is selected in a 待派发 row
- **THEN** the select reserves the leading avatar space, and no option text contains both 在跑 and 排队

