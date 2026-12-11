## ADDED Requirements

### Requirement: Tasks page with scopes and saved views
The client MUST provide a `/tasks` page with:
- a sidebar of scopes: Inbox, Today, Upcoming, All, Assigned to Bots, Review; projects with sections; tags;
- a view tab bar;
- the existing side pane for task detail.

The scope MUST be in `?scope=` and the view in `?view=`. Each scope MUST offer built-in views per available layout (list, board, table, agenda, calendar, and timeline when `todo_schedule` is declared). Users MUST be able to add, rename, duplicate and delete their own views.

Saved views MUST store rules only (scope, filter, sort, group, columns, layout options), never task text. At most 30 views are stored, and invalid entries MUST be dropped on load. A legacy `/quests?tab=todos` link MUST land on `/tasks`: on `scope=smart:all` by default, or on the tag scope when it carries `?tag=`.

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
- **Table.** It MUST edit cells in place (title, status via actions, priority, assignee, project, section, start, due, tags, project properties). Enter starts editing, Escape cancels, and arrow keys move. A failed write MUST roll back and show the reason.
- **Agenda.** It MUST list overdue work and then each day, and support dragging to another day.
- **Calendar.** It MUST show month and week grids. Dropping on a day changes the date and keeps the time of day.
- **Timeline.** It MUST draw a bar from `start_at` (default one day before due) to `due_at`. Dragging moves the bar and dragging an edge resizes it. A start after the due date MUST be rejected.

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
