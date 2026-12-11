# social-realtime Specification

## Purpose
Define the behavioral contract and invariants for client social realtime in Lares, covering Refetch on social.changed; Polling is only a fallback.
## Requirements
### Requirement: Refetch on social.changed
When the workbench event stream delivers `social.changed`, the stage MUST refetch if `space_ref` is missing or matches. Group chat MUST refetch if `topic` is `group` and `group_ref` is missing or matches. The space list MUST refetch on `topic: space`. Events within 250 ms MUST be merged into one refetch.

#### Scenario: Another device writes
- **WHEN** device B changes the space that device A is viewing on the stage
- **THEN** A refetches the stage within 5 seconds, without waiting for the poll

### Requirement: Polling is only a fallback
While the event stream is connected, stage polling MUST be no more often than every 60 seconds. While it is disconnected, the 8-second poll MUST resume.

#### Scenario: Stream drops
- **WHEN** the event stream subscription ends
- **THEN** the stage polls every 8 seconds again

