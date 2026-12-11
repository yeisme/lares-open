# Agent Plan

## ADDED Requirements

### Requirement: Plan records SHALL use a versioned lifecycle

The contract SHALL expose assistant.agent_plan.v1, statuses from drafting through completed, cancelled and reconciling, autonomous and guided modes, and approve-then-auto or full-auto execution policies.

#### Scenario: Guided plan waits for decisions

- WHEN a plan contains unanswered decisions
- THEN its status SHALL be awaiting_decision and the client SHALL submit selected option ids before proposing it.

### Requirement: Plan writes SHALL be optimistic-lock safe

Plan mutation inputs SHALL carry an optional If-Match ETag and ETags SHALL encode only an opaque plan reference and positive revision.

#### Scenario: Host paths are rejected

- WHEN markdown, title, step text, or a reference contains a host absolute path
- THEN validation SHALL fail without returning the path in a generated ETag.
