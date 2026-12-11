# task-projects Specification

## Purpose
Define the behavioral contract and invariants for task projects in Lares, covering Projects, sections and properties are capability-gated; Subtasks are one level; Tags are scopes with a manager.
## Requirements
### Requirement: Projects, sections and properties are capability-gated
When `todo_projects` is declared, the client MUST let the user:
- create, rename, recolour and archive projects;
- add, rename, reorder and remove sections;
- define properties (text, number, select, checkbox, date; at most 20) that appear as table columns and in the form-style create dialog.

Colours MUST be semantic names, not hex values. When the capability is not declared, project UI MUST be hidden and tasks MUST still work as a single list.

#### Scenario: Not declared
- **WHEN** the control plane omits `todo_projects`
- **THEN** the sidebar shows no project tree and no「新建项目」(new project) button

### Requirement: Subtasks are one level
When `todo_subtasks` is declared, tasks MAY have `parent_ref`, and subtasks MUST NOT have children. The list and table MUST indent subtasks under their parent and show done/total progress. The side pane MUST link to the parent and list subtasks.

#### Scenario: Indent rejected
- **WHEN** the user tries to make a subtask the parent of another task
- **THEN** the write is rejected with「子任务只允许一层」(subtasks can only be one level)

### Requirement: Tags are scopes with a manager
Clicking a tag chip MUST switch to the tag scope (`?scope=tag:<name>`). The sidebar tag manager MUST show usage counts and support rename/merge and delete across all tasks, reporting how many were updated.

#### Scenario: Rename a tag
- **WHEN** the user renames「周报」(weekly report) to「周报汇总」(weekly report summary)
- **THEN** every task with the tag is updated and the outcome says how many

