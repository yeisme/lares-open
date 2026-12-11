# steward-acceptance Specification

## Purpose
Define the behavioral contract and invariants for steward acceptance in Lares, covering Steward acceptance endpoint SHALL report per-day facts with null for unknown; Briefs SHALL record delivery; Edit intents MAY carry before and after text.
## Requirements
### Requirement: Steward acceptance endpoint SHALL report per-day facts with null for unknown
`GET /v1/steward/acceptance?days=N` SHALL return owner-scoped, read-only rows (oldest first) with `date`, `brief_delivered`, `spend` and `unapproved_external_writes`, plus `generated_at`. Unknown values SHALL be `null`, never 0.

#### Scenario: No audit coverage
- **WHEN** a day precedes the audit coverage start
- **THEN** `unapproved_external_writes` SHALL be null

#### Scenario: Unapproved executed write
- **WHEN** a Tier 2 intent reached an executed state without a recorded approval
- **THEN** it SHALL be counted on the day it was last updated

### Requirement: Briefs SHALL record delivery
A brief SHALL carry `delivered`, `delivered_at` and `channels`, with `delivered` true only after it was actually posted.

#### Scenario: Brief posted
- **WHEN** a brief is posted to the steward Bot conversation
- **THEN** `GET /v1/steward/briefs` SHALL return `delivered: true` with `channels: ["chat"]`

### Requirement: Edit intents MAY carry before and after text
A Tier 2 ActionIntent SHALL expose `preview_before` and `preview_after` only when the submitter supplied both prior and proposed text, and the payload digest SHALL bind them.

#### Scenario: Only proposed text supplied
- **WHEN** only one of the two texts is supplied
- **THEN** neither preview field SHALL be set

