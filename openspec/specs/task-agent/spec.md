# task-agent Specification

## Purpose
Define the behavioral contract and invariants for task agent in Lares, covering Breakdown is previewed before anything is written; Describe a view in one sentence; Bot and team tasks tab.
## Requirements
### Requirement: Breakdown is previewed before anything is written
When `todo_breakdown` and `todo_subtasks` are declared, open, doing, or blocked top-level tasks MUST offer「让助手拆解…」in their menu and side pane, presenting up to 12 editable steps (title, priority, assignee, add/remove) regenerable with a hint. No subtask MUST be written before user approval; approval MUST create subtasks under the parent project/section with progress feedback, keeping remaining steps on partial failure.

#### Scenario: Edit then approve
- **WHEN** the proposal has 4 steps, the user removes one, edits a title, and approves
- **THEN** the side pane lists 3 subtasks with the edited title and shows「0/3」

### Requirement: Describe a view in one sentence
The view「+」menu MUST offer「用一句话描述…」(describe in one sentence).
- When `todo_view_describe` is declared, the sentence MUST go to the assistant.
- Otherwise, or on failure, it MUST use the local keyword parser.

The source MUST be labelled. The result MUST be filter syntax plus layout, group, sort and show-done. It MUST be previewed as rules (query, layout, group, sort) and saved only when the user confirms. The proposal MUST NOT contain task text.

#### Scenario: Assistant proposal
- **WHEN** the user writes「分给 Hermes 的高优先级，用表格」(Hermes's high-priority tasks, as a table)
- **THEN** the preview shows「助手理解」(assistant interpretation), a table layout and `p0 & @bot_hermes_steward | p1 & @bot_hermes_steward`, and saving adds a selected view tab

### Requirement: Bot and team tasks tab
The Bot and team inspector MUST have a「任务」(tasks) tab (`?pane=tasks`) when `features.todos` is declared. It MUST show the tasks assigned to that Bot or team with list, board and table layouts, the batch bar, and a link to `/tasks`. It MUST state that queued work is not done.

#### Scenario: Open from stats
- **WHEN** the user clicks a Bot row in the stats「任务」tab
- **THEN** the Bot inspector opens on its「任务」tab

