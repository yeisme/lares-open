# connector-setup Specification

## Purpose
Define the behavioral contract and invariants for connector setup in Lares, covering Framework catalog; Create without secrets.
## Requirements
### Requirement: Framework catalog
The connectors page MUST list the available frameworks and label each as native or reused open source, with license, platforms, state, and setup steps. A framework that is not installed, not supported, or in an unknown state MUST NOT be used to create a connector. A homepage link MUST be accepted only if it is https.

#### Scenario: OpenClaw not installed
- **WHEN** OpenClaw's state is not_installed
- **THEN** its 「新建」 is disabled and the install hint is shown

### Requirement: Create without secrets
The create form MUST NOT collect secrets. A secret field MUST only point to the control plane's credential entry. A connector created here MUST be removable after confirmation; existing connectors MUST NOT be removable from here. Without `connector_setup`, the catalog MUST be read-only.

#### Scenario: Webhook signing secret
- **WHEN** the user creates a Webhook connector
- **THEN** the signing secret field shows 「不在这里填」 and the page has no password field

