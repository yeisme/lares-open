# task-views Specification

## Purpose
Define the behavioral contract and invariants for task views in Lares, covering Tasks page with scopes and saved views; Filter syntax round-trips; Table, agenda, calendar and timeline; Unified drop targets and marquee.
## Requirements
### Requirement: Tasks page with scopes and saved views
`/tasks` MUST render a scope sidebar (`?scope=` for smart lists, projects/sections, and tags), a view tab bar (`?view=` for list, board, table, agenda, calendar, and schedule-gated timeline), and the task detail side pane. Users MUST be able to create, rename, duplicate, and delete up to 30 rule-only saved views (never storing task text; invalid entries dropped on load). Legacy `/quests?tab=todos` MUST route to `/tasks` (`scope=smart:all` or matching `?tag=`).

#### Scenario: Saved view survives reload
- **WHEN** the user saves a table view with filter `p0 & @bot_x` and reloads
- **THEN** the view tab is still there, selected, and shows only matching tasks

#### Scenario: Legacy link
- **WHEN** the user opens `#/quests?tab=todos`
- **THEN** the URL becomes `#/tasks?scope=smart:all` and the「全部」(all) scope is current

### Requirement: Filter syntax round-trips
The view filter MUST accept a Todoist-style subset: `today`, `overdue`, `tomorrow`, `7天`, `无日期`, `p0`–`p3`, `#tag`, `@me` / `@bot_ref`, `项目:名称`, `状态:x`, with `&` and `|`. Rendering the parsed filter MUST give a query that parses to the same filter. Unrecognised terms MUST be listed as errors while the rest still applies.

#### Scenario: Partial filter
- **WHEN** the user enters `p1 & foo`
- **THEN** the view applies `p1` and shows「没认出：foo」(not recognised: foo)

### Requirement: Table, agenda, calendar and timeline
- **Table:** MUST support inline cell edits (keyboard navigation, Enter/Escape) and roll back failed writes with reasons.
- **Agenda:** MUST list overdue then daily items with cross-day drag.
- **Calendar:** MUST show month/week grids where day drops preserve time-of-day.
- **Timeline:** MUST render `start_at`..`due_at` bars with move/resize handles and reject `start_at` after `due_at`.

#### Scenario: Calendar drop keeps the time
- **WHEN** a task due 11/20 15:00 is dropped on 11/14
- **THEN** its due becomes 11/14 15:00

### Requirement: Unified drop targets and marquee
Every drop target (sidebar project, section, smart list or tag; calendar day; group header) MUST resolve through one function. That function either returns a patch or a reason, which is shown without writing. Each drag MUST have a keyboard equivalent and an `aria-live` announcement.

Pressing on empty space in list or table views and dragging past 5px MUST draw a selection box that selects the rows it touches. Ctrl/⌘/Shift MUST extend the existing selection. The count MUST be announced.

#### Scenario: Drop on the same project
- **WHEN** a task already in project A is dropped on project A
- **THEN** nothing is written and「已经在这里了」(already here) is announced

#### Scenario: Marquee into the batch bar
- **WHEN** the user drags a box over all rows in the list
- **THEN** the batch bar reports all of them selected

