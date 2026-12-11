## Why

Tasks lived inside `/quests?tab=todos` with only two views (list and board). Projects were borrowed from `goal_ref`, and there were no sections, subtasks, start dates or custom properties. Statistics showed three live numbers. People who manage work in Todoist or Notion expected:

- Smart lists (Inbox / Today / Upcoming).
- Projects with sections, and tags as first-class scopes.
- Database-style views (table, calendar, timeline) with saved rules.
- Drag-and-drop everywhere.
- Help from Bots: break a task down, describe a view in one sentence, hand a selection to a Bot.

## What Changes

- **Contract (optional, fail-closed).**
  - `TodoItem` gains `project_ref`, `section_ref`, `parent_ref` (one level), `start_at` and `props`.
  - New `TodoProject` (sections, `prop_defs`, semantic colour name), `TodoBreakdownProposal` and `TodoViewProposal`.
  - Capabilities `todo_projects`, `todo_subtasks`, `todo_schedule`, `todo_props`, `todo_breakdown` and `todo_view_describe`. Each new entry point is hidden when its capability is not declared.
- **View model** in `packages/client-core/src/todo-views.ts`:
  - Scopes, a Todoist filter syntax subset that round-trips, sort and group.
  - Calendar, agenda and timeline maths.
  - Subtask tree, unified drop targets (`taskDropPatch`), saved-view validation.
  - `describeView` (local keyword fallback).
- **Stats.** `todo-stats.ts` adds `taskStats`, a pure snapshot-only calculation.
- **`/tasks` page.**
  - Three columns: sidebar with smart lists, projects and sections, tags and the tag manager; a Notion-style view tab bar with saved views; the existing side pane.
  - Six layouts: list, board, table (editable cells, property columns), agenda (Today / Upcoming), calendar (month/week) and timeline.
  - Marquee selection plus the batch bar.
  - `/quests?tab=todos` redirects to `/tasks?scope=smart:all`, keeping other parameters (a legacy `?tag=` becomes a tag scope).
- **Agent.**
  - 「让助手拆解…」(have the assistant break it down): a proposal is previewed and edited, and subtasks are created only after approval.
  - 「用一句话描述…」(describe in one sentence): the assistant or local parser produces filter syntax, previewed before saving.
  - Bot and team inspector「任务」(tasks) tab built from the same view components.
- **Statistics.** A「任务」(tasks) tab on `/stats` with:
  - live numbers;
  - a 14-day done/created trend;
  - ageing and stuck work;
  - median completion time;
  - Bot outcomes (queued ≠ done);
  - breakdowns by assignee, project and tag.

## Impact

- Client only. `agent/personal-assistant` is unchanged. The backend work is in `docs/design/task-management-v2-backend-proposal.md` (`INTEGRATION_PENDING`).
- Saved views store rules only (no task text) in UI prefs. They are capped at 30 and validated on load.
- The old `pages/quests/TodosTab.tsx` is removed. The e2e specs that targeted it now target `/tasks`.
