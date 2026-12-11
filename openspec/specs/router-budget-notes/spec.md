# router-budget-notes Specification

## Purpose
Define the behavioral contract and invariants for router budget notes in Lares, covering Show who picked the speaker and budget refusals.
## Requirements
### Requirement: Show who picked the speaker and budget refusals
Group messages carrying a router-pick block MUST show whether a rule or the small model picked the speaker. Messages carrying a budget-blocked block MUST show a warning chip naming the Bot. Budget numbers the server does not report MUST stay `null`, not `0`.

#### Scenario: Budget exhausted
- **WHEN** a group message has a `budget_blocked` note
- **THEN** a chip says the Bot's daily budget is used up and it did not speak

