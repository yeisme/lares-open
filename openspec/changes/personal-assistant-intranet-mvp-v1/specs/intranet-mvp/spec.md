## ADDED Requirements

### Requirement: Production startup SHALL use durable persistence
The production control plane SHALL use PostgreSQL persistence and SHALL NOT silently fall back to the in-memory store.

#### Scenario: Production has no database configuration
- **WHEN** the service starts with `NODE_ENV=production` and no `DATABASE_URL`
- **THEN** startup SHALL fail with a configuration error
- **AND** the service SHALL NOT start an in-memory control plane

#### Scenario: PostgreSQL state exists after restart
- **WHEN** the service writes a Goal and then restarts against the same database
- **THEN** the Goal, event cursor and idempotency record SHALL be restored
- **AND** the restored data SHALL retain its owner scope

### Requirement: Proxy identity SHALL be fail-closed
The production HTTP surface SHALL use a trusted reverse-proxy identity header and SHALL ignore client-supplied development identity headers.

#### Scenario: Trusted proxy supplies identity
- **WHEN** `PA_AUTH_MODE=proxy` and `X-Authenticated-User` is present
- **THEN** the request SHALL execute in that owner scope
- **AND** `X-User-Ref` SHALL NOT override it

#### Scenario: Proxy identity is missing
- **WHEN** `PA_AUTH_MODE=proxy` and no valid `X-Authenticated-User` is present
- **THEN** the request SHALL return `401 authentication_required`
- **AND** no domain mutation SHALL occur

### Requirement: Readiness SHALL expose dependency blockers
The readiness endpoint SHALL distinguish authentication, persistence, scheduler and Hermes readiness.

#### Scenario: Hermes is not configured
- **WHEN** the real Hermes adapter is selected without `HERMES_API_KEY`
- **THEN** `/readyz` SHALL return `status=blocked`
- **AND** the response SHALL identify Hermes as blocked
- **AND** the service SHALL NOT claim that fake mode is active

### Requirement: Scheduler SHALL be idempotent and reconcile-only for unknown runs
The background scheduler SHALL execute due control-plane work without blindly resubmitting uncertain side effects.

#### Scenario: Due Goal is discovered
- **WHEN** the scheduler observes a due Goal
- **THEN** it SHALL create at most one Run for the stable decision key
- **AND** repeated scheduler ticks SHALL not create duplicate Runs

#### Scenario: Hermes result is unknown
- **WHEN** Hermes acceptance or completion cannot be determined
- **THEN** the Run SHALL remain `unknown` or `reconcile_required`
- **AND** the scheduler SHALL request reconciliation rather than submit a duplicate Run
