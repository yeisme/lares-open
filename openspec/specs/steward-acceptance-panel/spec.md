# steward-acceptance-panel Specification

## Purpose
Define the behavioral contract and invariants for steward acceptance panel in Lares, covering Seven-day acceptance table; Wire contract and coverage.
## Requirements
### Requirement: Seven-day acceptance table
Under 统计 the tab 「管家验收」 MUST list the last seven days with: brief delivered (是/否), brief token usage against the budget, and unapproved external writes. A value the backend does not provide MUST read 「未知」, never 0. The tab MUST be absent when the steward API is absent.

#### Scenario: Unavailable write count
- **WHEN** the backend gives no unapproved-write count
- **THEN** the cell reads 「未知」 and the summary tile reads 「未知」 rather than 0

### Requirement: Wire contract and coverage
The panel MUST read `GET /v1/steward/acceptance?days=7`, fall back to a derivation from overview and briefs when it returns 404, and render days before `audit_coverage_since` as 「未知」 for external writes with a footnote naming the coverage date and that only Tier 2+ intents are counted.

#### Scenario: Endpoint absent
- **WHEN** the acceptance endpoint returns 404
- **THEN** the panel still lists seven days derived from briefs, without a coverage footnote

