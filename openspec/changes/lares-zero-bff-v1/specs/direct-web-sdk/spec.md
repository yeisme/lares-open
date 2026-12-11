## ADDED Requirements

### Requirement: Web transport selection

Web MUST use the direct control-plane SDK by default. Production artifacts MUST exclude demo implementations and media.

#### Scenario: A live request fails
- **WHEN** a document without an explicit mock query cannot reach the control plane
- **THEN** the client reports the live error and does not load a demo transport

#### Scenario: An explicit demo session
- **WHEN** a development or demo build opens with mode=mock in the document query
- **THEN** it loads the mock package before mounting the workbench
