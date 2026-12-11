## Decisions

- **Separate page, same components.**
  - `/tasks` reuses `TodoRow`, `KanbanBoard`, `TodoSideView`, `TagManager` and the dispatch host.
  - The Bot inspector tab and the stats tab call the same `applyView` / `taskStats` pure functions, so a number on `/stats` and a row on `/tasks` cannot disagree.
- **Views are rules.**
  - `TaskViewSpec` is a scope, a filter tree, sort, group, columns and layout options.
  - Built-in views per scope (`b-…`) can be customised; the customised copy is saved under the same id.
  - The active view per scope is remembered.
  - A scope with no remembered view falls back to the legacy `todoView` preference (list/board).
- **One filter language.**
  - The filter syntax is a Todoist subset.
  - Both the assistant (`POST /v1/todo-views:describe`) and the local `describeView` return filter syntax. The client parses it with its own parser and shows the result before anything is saved. Unknown words are reported, never turned into search text.
- **Drop targets are data.**
  - Every drop target (sidebar project, section, smart list or tag; calendar day; group header) is a `data-task-drop` key resolved by `taskDropPatch`. It returns a patch or a human reason.
  - Bot targets keep their own confirmation dialog.
  - Each drag has a keyboard equivalent (context menu「移到…」(move to…) /「改期到…」(reschedule to…)) and an `aria-live` announcement.
- **Marquee.** Marquee selection starts only on empty space (not on rows, buttons or inputs) after 5px. Ctrl/⌘/Shift extends the selection. The result is announced.
- **Breakdown is a proposal.**
  - Nothing is written until approval.
  - Approval creates subtasks one by one with the parent's project and section. On partial failure, the remaining steps stay in the preview.
  - Subtasks are one level deep.
- **Stats from the snapshot only.**
  - The snapshot holds open work plus the latest closed items. Completion time is approximated by `updated_at`, and the UI says so.
  - The median needs at least 3 samples.
  - Unknown outcomes and blocked work are counted separately from done.

## Risks

- Without `completed_at`, completion trends drift when a done task is edited later. The backend proposal adds `completed_at`.
- The batch bar sends one PATCH per task. A `POST /v1/todos:batch` endpoint is proposed but not required.
