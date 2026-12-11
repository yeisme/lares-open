# event-cues Specification

## Purpose
Define the behavioral contract and invariants for event cues in Lares, covering Cues follow preferences and never overclaim.
## Requirements
### Requirement: Cues follow preferences and never overclaim
A Bot or agent reply MUST map to `reply`, a new approval to `attention`, a completed run to `done` and a failed run to `error`. Other run statuses MUST produce no cue. Sounds MUST play only while the page is visible, and notifications only while it is hidden, each behind its own preference. When the screen is locked the notification body MUST be masked. Cue text MUST NOT say that a goal is complete.

#### Scenario: Locked reply
- **WHEN** a Bot reply arrives while locked and the page is hidden
- **THEN** the notification body reads "解锁后查看内容"

