# stats-neutral-numbers Specification

## Purpose
Define the behavioral contract and invariants for stats neutral numbers in Lares, covering Neutral stat numbers with tone shapes; Heatmap summary.
## Requirements
### Requirement: Neutral stat numbers with tone shapes
`StatTile` numbers MUST use the foreground colour. A non-neutral tone MUST be shown as a small shape before the label: a dot for info, a triangle for warning, a cross for destructive and a check for success. The shapes keep the tones distinguishable without colour.

#### Scenario: Stats overview
- **WHEN** the stats overview renders
- **THEN** all StatTile numbers share one computed colour, and each toned tile has a `data-tone-shape` mark

### Requirement: Heatmap summary
The 「什么时候在跑」 card MUST end with a summary of 总运行, 最忙的一天 and 安静时段, plus a 少–多 legend. The 安静时段 is the longest run of hours with zero runs across the week, including runs that wrap past midnight. It MUST NOT be invented when every hour has runs.

#### Scenario: Summary present
- **WHEN** the heatmap has data
- **THEN** `stats-heatmap-summary` shows 总运行, 最忙的一天 and 安静时段

