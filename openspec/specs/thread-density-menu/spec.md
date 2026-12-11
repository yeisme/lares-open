# thread-density-menu Specification

## Purpose
Define the behavioral contract and invariants for thread density menu in Lares, covering Step density lives in the thread header.
## Requirements
### Requirement: Step density lives in the thread header
The 步骤显示 control MUST be an icon menu in the conversation header and MUST NOT overlay the transcript. The menu MUST offer three radio items, MUST mark the current one, and MUST state that approvals, questions and errors are always shown. When the choice is not the default, the trigger MUST carry a visual dot and expose `data-density`.

#### Scenario: Nothing covers the first card
- **WHEN** a team conversation opens
- **THEN** `timeline-density-row` does not exist and `thread-density` sits above the first message

#### Scenario: Choice persists
- **WHEN** the user picks 隐藏全部步骤 and reloads
- **THEN** `thread-density` has `data-density="hide_all"`

