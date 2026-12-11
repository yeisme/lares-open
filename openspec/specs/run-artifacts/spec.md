# run-artifacts Specification

## Purpose
Define the behavioral contract and invariants for run artifacts in Lares, covering Control plane SHALL expose run steps as safe summaries; Control plane SHALL serve artifacts with safe content delivery.
## Requirements
### Requirement: Control plane SHALL expose run steps as safe summaries
The control plane SHALL expose `assistant.run_step.v1` records per run through `GET /v1/runs/{ref}/steps`, ordered by `seq`, isolated per owner, and SHALL NOT include raw prompts, reasoning, credentials or provider payloads in step titles.

#### Scenario: Fake run progresses through scripted steps
- **WHEN** a team dispatch starts a run in fake mode
- **THEN** the control plane SHALL emit `run.step_started` and `run.step_finished` events in seq order
- **AND** when the script ends the run status SHALL become `completed` while the goal status stays unchanged

#### Scenario: Real mode without detailed steps
- **WHEN** the real adapter reports only status changes
- **THEN** the control plane SHALL synthesize at most accepted, running and finished steps with `source = control_plane_synth`

#### Scenario: Cross-owner step read
- **WHEN** another owner requests the steps of a run
- **THEN** the control plane SHALL answer 404

### Requirement: Control plane SHALL serve artifacts with safe content delivery
The control plane SHALL list and describe `assistant.artifact.v1` records and SHALL serve their content through `content_path` with single-range support, `nosniff`, sandbox CSP for SVG and HTML, and 423 for private artifacts while the device is locked.

#### Scenario: Range request for audio
- **WHEN** a client requests `Range: bytes=0-1023` for an audio artifact
- **THEN** the control plane SHALL answer 206 with a matching `Content-Range`

#### Scenario: Locked private artifact
- **WHEN** the device is locked and a private artifact's content is requested
- **THEN** the control plane SHALL answer 423 `device_locked`
- **AND** snapshot and list projections SHALL omit its excerpt and peaks

#### Scenario: Bot reply with attachment
- **WHEN** a fake bot replies to a message asking for an image
- **THEN** the reply message SHALL carry `attachments` referencing an image artifact owned by the same owner

