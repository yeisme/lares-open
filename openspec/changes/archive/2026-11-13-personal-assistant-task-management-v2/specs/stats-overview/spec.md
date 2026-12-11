## ADDED Requirements

### Requirement: Task statistics tab
`/stats?tab=tasks` MUST be available when `features.todos` is declared. It MUST compute from the current snapshot only and show:
- live counts: open, due today, overdue, blocked, review, and due this week done/total;
- a 14-day done/created trend;
- ageing buckets of open work and the longest-blocked tasks;
- median completion days (shown only with at least 3 samples);
- Bot and team outcomes, with unknown and blocked counted separately from done;
- a breakdown by assignee, project and tag.

It MUST say that only the latest closed tasks are in the snapshot and that completion time is approximated by the last update. Rows MUST open the matching `/tasks` scope or Bot tasks tab.

#### Scenario: Project row
- **WHEN** the user clicks the project row for `prj_ops`
- **THEN** the app navigates to `/tasks?scope=project%3Aprj_ops`
