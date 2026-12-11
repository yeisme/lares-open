## ADDED Requirements

### Requirement: Goal state SHALL be independent from Hermes terminal text
The control plane SHALL persist Goal status and completion evidence separately from Hermes Run output.

#### Scenario: Hermes claims completion without evidence
- **WHEN** a Run completes with text that says the Goal is done
- **THEN** the Goal SHALL remain active, waiting or blocked
- **AND** no completion event SHALL be emitted without accepted evidence

### Requirement: Duplicate observations SHALL not create duplicate effects
The control plane SHALL deduplicate observations by owner and source event identity before proactivity decisions.

#### Scenario: Connector retries an event
- **WHEN** the same source event is submitted twice
- **THEN** the second request SHALL return the existing observation
- **AND** it SHALL not create another Run or notification

### Requirement: Unknown runs SHALL be reconcile-only
The control plane SHALL preserve the original run and idempotency identity when Hermes acceptance is unknown.

#### Scenario: Hermes response is lost
- **WHEN** the adapter cannot determine whether a Run was accepted
- **THEN** the Run SHALL become unknown/reconcile_required
- **AND** a second submission SHALL be rejected until reconciliation

### Requirement: Product projections SHALL be actor scoped
The control plane SHALL scope Goal, Observation, Run, Approval and event projections by actor ref.

#### Scenario: Actor guesses another actor ref
- **WHEN** a user requests a resource owned by another actor
- **THEN** the API SHALL return not found without revealing ownership or content
