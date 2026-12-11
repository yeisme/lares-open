# personal-assistant-v3-memory-verifier Specification

## Purpose
Define the behavioral contract and invariants for personal assistant v3 memory verifier in Lares, covering Temporal facts SHALL supersede older facts on the same topic; Deliverable review SHALL be independent; Watcher events SHALL be idempotent and bounded; Browser copilot and federation bridges SHALL fail closed.
## Requirements
### Requirement: Temporal facts SHALL supersede older facts on the same topic
The control plane SHALL mark the previous active fact on the same space and topic as superseded when a newer fact is admitted, and SHALL NOT inject superseded facts into prompt context.

#### Scenario: Budget is revised
- **WHEN** a space already has an active budget fact and a newer budget fact is admitted
- **THEN** the older fact status SHALL be superseded
- **AND** prompt context for that space SHALL contain only the newer active fact

### Requirement: Deliverable review SHALL be independent
The author of a deliverable SHALL NOT stamp it. A failed second review round SHALL escalate to a human.

#### Scenario: Self review
- **WHEN** the reviewer ref equals the author ref
- **THEN** the review SHALL be rejected

#### Scenario: Second failure
- **WHEN** any check fails on round 2
- **THEN** the verdict SHALL be needs_human

### Requirement: Watcher events SHALL be idempotent and bounded
Watcher wakes SHALL replay the same idempotency key and SHALL reject autonomy above draft level.

#### Scenario: Duplicate key
- **WHEN** the same idempotency key is submitted twice
- **THEN** the second response SHALL replay the first event

### Requirement: Browser copilot and federation bridges SHALL fail closed
Browser takeover SHALL pause automated actions until resumed; demo playbooks SHALL forbid executable code and credential vault URLs; group mirrors SHALL exclude personal memory; guest passes SHALL persist only `token_sha256` and cap `autonomy_ceiling <= 1`.

#### Scenario: Guest pass issuance and verification
- **WHEN** a guest pass is issued and used across restarts
- **THEN** only the SHA-256 hash SHALL be stored in Drizzle
- **AND** turns beyond `max_turns` or after revocation SHALL be rejected with 409

### Requirement: Grounded runtime turns and V3 eval suite SHALL preserve safety invariants
Grounded social turns SHALL inject only active space-scoped `ContextPack` facts (`<= 2048` bytes), map ambiguous LLM failures to `unknown` without blind retry, and pass the deterministic V3 anti-pollution and red-team eval suite.

#### Scenario: Ambiguous LLM timeout
- **WHEN** a Steward LLM call ends in an unknown outcome
- **THEN** the social bot activity SHALL become `unknown` (`reconcile_required: true`) without automatic retry

