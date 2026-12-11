# Capability: social-org-genome

## ADDED Requirements

### Requirement: Spaces SHALL isolate roster, memory and budget
The control plane SHALL store OrgSpaces of kind company, family or town, each with its own roster, group threads, skin, budget pool and daily rituals. Every retrieval path SHALL filter by `space_ref`, and no cross-space retrieval endpoint SHALL exist.

#### Scenario: Personal family memory never leaks
- **WHEN** a family-space memory item with domain `personal` exists and company and town spaces are queried
- **THEN** no company or town retrieval SHALL return that item

#### Scenario: Cross-user space is not found
- **WHEN** a user requests another user's space
- **THEN** the control plane SHALL return 404

#### Scenario: Capability off
- **WHEN** `social_workos_v2` is false
- **THEN** social routes SHALL return 404 `not_found`

### Requirement: Genome writes SHALL be revision-guarded and sanitized
`PATCH /v1/social/bots/:bot_ref/genome` SHALL require If-Match. A stale revision SHALL return 409 `revision_conflict`. The genome JSON SHALL be at most 16KB, unknown enums SHALL be rejected with 400 `invalid_argument`, and suspected secrets SHALL be stripped or rejected before storage. Redline text SHALL NOT be logged.

#### Scenario: Stale genome revision
- **WHEN** If-Match differs from the genome revision
- **THEN** the control plane SHALL return 409 `revision_conflict` and SHALL NOT change the genome

#### Scenario: Oversized appearance
- **WHEN** the appearance exceeds 16KB
- **THEN** the control plane SHALL return 400 `invalid_argument`

### Requirement: Budget guard SHALL treat unknown as not zero
A Bot whose daily budget is exhausted SHALL become `off_duty` and the control plane SHALL raise an overtime request. Unknown spend SHALL NOT be treated as 0.

#### Scenario: Budget hit
- **WHEN** `spent_today_units` reaches `daily_budget_units`
- **THEN** the Bot SHALL be `off_duty`, no new task SHALL be assigned and an overtime request SHALL exist

#### Scenario: Unknown spend
- **WHEN** `spent_today_units` is null
- **THEN** the guard SHALL apply the conservative `over_budget_policy` branch

### Requirement: Promotion SHALL need human approval
Meeting thresholds SHALL create a promotion proposal only. `rank` and Lead eligibility SHALL change only after `POST /v1/social/bots/:bot_ref/promotion/approve`.

#### Scenario: Thresholds met
- **WHEN** completed quests, first-pass rate and taste hits exceed the thresholds
- **THEN** `promotion.proposed` SHALL be emitted and `rank` SHALL be unchanged

#### Scenario: Approve
- **WHEN** the user approves the promotion
- **THEN** `rank` SHALL increase by one level and Lead eligibility SHALL be set
