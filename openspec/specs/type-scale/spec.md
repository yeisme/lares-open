# type-scale Specification

## Purpose
Define the behavioral contract and invariants for type scale in Lares, covering Type scale; Softer chart colours in dark mode.
## Requirements
### Requirement: Type scale
Text MUST use the scale 12 (xs), 13 (`meta`), 14 (sm), 16 (base), 20 (xl) and 28 (`display`). Sizes of 10 and 11 px MUST be limited to badges, keycaps and counts. Header and stat numbers MUST be tabular, with a light weight.

#### Scenario: Stat tile
- **WHEN** a stat tile renders
- **THEN** its value uses `text-xl font-light tabular-nums`

### Requirement: Softer chart colours in dark mode
Large good and bad fills in charts MUST use the `chart-good` / `chart-bad` tokens. In dark mode these MUST be one step less saturated than the semantic success and destructive colours. No new hex colours may appear outside `tailwind.css`.

#### Scenario: Dark stats
- **WHEN** dark mode is on
- **THEN** `--bg-chart-good` differs from `--bg-success`

