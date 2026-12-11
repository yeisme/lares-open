## 1. Contract and mock
- [x] 1.1 Optional `TodoItem` fields, `TodoProject`, breakdown and view proposals, capabilities
- [x] 1.2 HTTP transport (`/v1/todo-projects`, `/v1/todos/:ref/breakdown`, `/v1/todo-views:describe`) and mock ledger with projects, sections, subtasks and props

## 2. View model
- [x] 2.1 Scopes, filter syntax, sort/group, saved-view validation
- [x] 2.2 Calendar, agenda, timeline, subtask tree, `taskDropPatch`, `describeView`
- [x] 2.3 `taskStats`

## 3. `/tasks` page
- [x] 3.1 Three-column shell, sidebar, view tabs, redirect from `/quests?tab=todos`
- [x] 3.2 List, board, table (editable cells, props), agenda, calendar, timeline
- [x] 3.3 Project settings (sections, props), form-style create, tag manager in sidebar
- [x] 3.4 Marquee and batch bar

## 4. Agent and Bots
- [x] 4.1 Breakdown preview → approve → subtasks
- [x] 4.2 Describe a view in one sentence
- [x] 4.3 Bot/team inspector「任务」tab

## 5. Statistics
- [x] 5.1 `/stats?tab=tasks`

## 6. Verification
- [x] 6.1 typecheck, lint, unit (`todo-views`, `tasks-v2-agent-stats`), build
- [x] 6.2 e2e `tasks-views`, `tasks-schedule`, `tasks-agent`; legacy specs moved to `/tasks`; axe light/dark
