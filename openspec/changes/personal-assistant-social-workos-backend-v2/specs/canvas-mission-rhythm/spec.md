# Capability: canvas-mission-rhythm

## ADDED Requirements

### Requirement: Canvas hunks with optimistic lock
`POST /v1/canvas/:doc_ref/proposals` SHALL return ordered hunks. `POST .../hunks/:hunk_id/decision` SHALL require If-Match and a stale revision SHALL return 409 `revision_conflict`. A rejection with a reason SHALL create a taste rule candidate and a preference nudge. External write-back SHALL require a Tier 2 approval matching `payload_digest`.

#### Scenario: Accept and reject
- **WHEN** hunk 1 is accepted and hunk 2 is rejected with a reason
- **THEN** the document SHALL contain hunk 1 only and a taste candidate SHALL exist

#### Scenario: Write-back without approval
- **WHEN** a write-back is requested without a matching Tier 2 approval
- **THEN** the response SHALL be 403 `approval_required`

### Requirement: Goal completion needs evidence
A Goal SHALL become `completed` only with an explicit CompletionEvidence. Completion of a Run, Subagent, Todo or terminal SHALL NOT complete a Goal.

#### Scenario: Run completes
- **WHEN** the last Run of a Goal completes
- **THEN** the Goal status SHALL remain unchanged

#### Scenario: Missing evidence
- **WHEN** a client completes a Goal without CompletionEvidence
- **THEN** the response SHALL be 409 `completion_evidence_required`

### Requirement: Unknown only reconciles
An action or Run in `unknown` SHALL expose only `reconcile`. Resubmission with the original idempotency identity SHALL be allowed only after `confirmed_not_applied`.

#### Scenario: Retry unknown
- **WHEN** a client retries an unknown action
- **THEN** the response SHALL be 409 `reconcile_required`

### Requirement: Bounded approval leases
A lease SHALL have an expiry and a count cap, SHALL increment use in the same transaction as the guarded action, and SHALL stop working after expiry, exhaustion or `POST /v1/leases/kill`.

#### Scenario: Kill switch
- **WHEN** `leases/kill` is called
- **THEN** every active lease SHALL be marked killed and the next guarded action SHALL return 403 `lease_inactive`

### Requirement: Rhythm, taste and playbooks
`GET /v1/rhythm/brief` SHALL be idempotent per space, kind and day and SHALL NOT call a paid model. Taste rules SHALL be listable and editable. `POST /v1/playbooks/extract` SHALL create a PromptApp draft from a successful Run or group chat.

#### Scenario: Locked redaction
- **WHEN** the device is locked
- **THEN** briefs, group summaries, canvas text and taste rules SHALL be returned as `redacted_preview` for non-public content

#### Scenario: Brief idempotency
- **WHEN** the morning brief is requested twice on one day
- **THEN** the same `brief_ref` SHALL be returned
