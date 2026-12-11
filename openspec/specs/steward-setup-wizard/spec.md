# steward-setup-wizard Specification

## Purpose
Define the behavioral contract and invariants for steward setup wizard in Lares, covering Three-step first-run wizard; Entry while not ready.
## Requirements
### Requirement: Three-step first-run wizard
The wizard MUST have three steps: model route (address, model, key), daily budget, send a test. Each step saves through `updateSettings` with the latest `revision`. The model MUST only be enabled after a test succeeds and the user confirms.

#### Scenario: Complete setup
- **WHEN** the user fills step 1, picks a budget, and the test succeeds
- **THEN** the steward is ready and the Today card no longer shows the wizard entry

#### Scenario: Failure does not enable
- **WHEN** the test fails
- **THEN** the failure message is shown and the model stays off

### Requirement: Entry while not ready
While the steward is not ready, the Today brief card MUST show `steward-wizard-open`. The settings panel MUST offer the same wizard.

#### Scenario: Not ready
- **WHEN** the steward overview says `ready` is false
- **THEN** the Today card shows `steward-wizard-open`

