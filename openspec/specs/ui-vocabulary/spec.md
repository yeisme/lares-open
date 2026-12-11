# ui-vocabulary Specification

## Purpose
Define the behavioral contract and invariants for ui vocabulary in Lares, covering One vocabulary table; Goal rule stated once.
## Requirements
### Requirement: One vocabulary table
Machine identifiers MUST be shown through `ui-kit/vocab.ts`. This covers statuses, kill switches, capabilities, trust tiers, device platforms, connection states and recovery reasons. Visible text MUST be Chinese, and the English name or raw id MUST move into `title`. An unknown status MUST show 「无法识别的状态」 with a destructive tone. An unknown capability MUST show its raw id rather than an invented name.

#### Scenario: System page
- **WHEN** the system page renders
- **THEN** no text such as `Kill-Switch`, `trusted_primary` or `local_wake` is visible

### Requirement: Goal rule stated once
The goal-completion rule MUST be shown once at the top of the goals list rather than on each card. A completed run or todo MUST NOT be presented as a completed goal.

#### Scenario: Goals tab
- **WHEN** the goals tab opens
- **THEN** `goals-rule` appears once

