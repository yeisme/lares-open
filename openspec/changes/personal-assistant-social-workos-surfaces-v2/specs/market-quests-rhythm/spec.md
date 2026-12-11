# Capability: market-quests-rhythm

## ADDED Requirements

### Requirement: Market tabs and fail-closed import
The client SHALL provide `#/market` with talents, org-packs and apps tabs, and SHALL redirect `#/apps` to `#/market?tab=apps`. An import rejected with 400 `invalid_argument` MUST show a field-level reason and MUST NOT install anything.

#### Scenario: Apps redirect
- **WHEN** the user opens `#/apps`
- **THEN** the location becomes `#/market?tab=apps`

#### Scenario: Malicious blueprint
- **WHEN** an imported JSON contains a script field, an unknown permission enum, an appearance over 16KB or an `sk-` secret
- **THEN** the client shows the 400 reason and the installed list is unchanged

#### Scenario: Missing connector
- **WHEN** a pack needs a connector that is not present locally
- **THEN** it is listed in the capability readiness list

### Requirement: Tryout drawer and idempotent install
The tryout drawer SHALL state zero write permission. "发 offer" SHALL choose a target space and a daily budget and call `install` with an `Idempotency-Key` that is reused on repeated clicks.

#### Scenario: Double click offer
- **WHEN** the user clicks "发 offer" twice
- **THEN** both requests carry the same `Idempotency-Key`

### Requirement: Quests views and lease bar
`#/quests` SHALL provide kanban, dag and timebox views. A goal MUST NOT be marked complete without a CompletionEvidence form. The lease bar SHALL show remaining count and expiry with a kill button calling `POST /v1/leases/kill`.

#### Scenario: Completion needs evidence
- **WHEN** the user tries to complete a goal without evidence
- **THEN** the submit button is disabled

#### Scenario: Kill leases
- **WHEN** the user confirms "全部终止"
- **THEN** the lease bar hides and the next action requires per-action approval

### Requirement: Rhythm, taste and capsule
The client SHALL show a space brief card on the first open of each day, the EOD 昨日小记, and an editable taste rule list. The desktop capsule (360×64) SHALL show active avatars, the Needs You count and inline approval of the most urgent item. When locked, capsule content MUST be redacted and screenshot capture MUST be unavailable (423).

#### Scenario: Locked capsule
- **WHEN** the system is locked
- **THEN** capsule avatars and summaries are redacted and capture returns 423

#### Scenario: Taste rule edit
- **WHEN** the user disables a taste rule
- **THEN** a PATCH is sent and the list shows it as disabled

### Requirement: Layout and style gates
All new surfaces SHALL pass `scripts/check-ui-selectors.mjs` with zero bare selectors and zero hardcoded hex colours, and SHALL have no horizontal page overflow and zero serious or critical axe violations at 1440, 1280, 1024 and 390 in light and dark.

#### Scenario: Selector check
- **WHEN** `node scripts/check-ui-selectors.mjs` runs
- **THEN** it reports zero violations
