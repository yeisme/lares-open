# Capability: live-stage

## ADDED Requirements

### Requirement: Stage modes and placement
The client SHALL render the live stage in three modes: `strip` (44px), `split` (220px, desktop default) and `theater` (fullscreen at `#/stage`). The stage SHALL appear at the top of `#/dispatch` and `#/bots`. At widths of 820px or less the stage MUST be a horizontally scrollable strip without page-level horizontal overflow.

#### Scenario: Desktop default
- **WHEN** `#/dispatch` renders at 1440px with `social_workos_v2` declared
- **THEN** the stage is in `split` mode with a height of 220px

#### Scenario: Narrow viewport
- **WHEN** the viewport is 390px wide
- **THEN** the stage is a strip and `document.documentElement.scrollWidth` does not exceed the viewport width

#### Scenario: Capability not declared
- **WHEN** the control plane does not declare `social_workos_v2`
- **THEN** no stage is rendered and `#/dispatch` is unchanged

### Requirement: Six zones with fail-closed placement
The stage SHALL place each Bot in one of six zones: work desks, roundtable, needs-you counter, archive shelf, cozy lounge, reconcile bay. A Bot whose activity or zone is unknown MUST be placed in the reconcile bay, and clicking it MUST offer only reconcile or replay.

#### Scenario: Debate gathers members
- **WHEN** the stage receives a `/debate` activity for three Bots
- **THEN** those three seats are in the roundtable zone and the speaker has the pulse indicator

#### Scenario: Needs You approve resumes
- **WHEN** a Bot with `needs_you` is clicked and the approval is granted
- **THEN** the sign is removed and the Bot leaves the counter after the resume event arrives

#### Scenario: Unknown activity
- **WHEN** a seat has an activity value the client does not recognise
- **THEN** the Bot is in the reconcile bay and no retry button is rendered

### Requirement: Keyboard equivalent interactions and reduced motion
Every drag interaction on the stage MUST have a keyboard equivalent. Characters SHALL be buttons with an accessible name of "name, state". Under `prefers-reduced-motion: reduce` zone changes MUST use fade only, poses MUST be static, and no character movement animation SHALL run.

#### Scenario: Keyboard assignment
- **WHEN** a character has focus and the user presses `A`
- **THEN** an assign picker opens and confirming it creates the task

#### Scenario: Drag a todo to a character
- **WHEN** a todo is dragged onto a character
- **THEN** a light confirmation appears before any task is created

#### Scenario: Reduced motion
- **WHEN** reduced motion is active and a Bot changes zone
- **THEN** no transform transition runs on the character element

### Requirement: Locked stage
When the device is locked, stage bubbles MUST show only "工作中 · 已保护" and MUST NOT render any non-public content.

#### Scenario: Locked bubbles
- **WHEN** `locked=true`
- **THEN** the bubble text equals "工作中 · 已保护" and contains no tool or file summary
