status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Phase 2 backend contract: steward bot, resident bots, inbox, notices, lifecycle

All routes are owner-scoped and return JSON. MCP actions run through `pa.execute` (discover with `pa.search`, domains `bot` / `inbox` / `team`).

## Steward = any bot
- `PUT /v1/steward/bot` `{bot_ref: string|null}` -> steward overview. `null` reverts to the default steward bot. MCP: `steward.set_bot`.
- A steward bot whose `runtime_ref` is not `rt_pa_native` answers through its own runtime.

## Resident bots
- `BotProfile.resident?: {enabled, interval_minutes (5..10080), prompt (<=1000), last_run_at?, last_run_ref?, updated_at}`.
- `PUT /v1/bots/:ref/resident` partial `{enabled?, interval_minutes?, prompt?}` -> bot (with vitals). `DELETE` removes the config.
- `POST /v1/bots/:ref/resident/run` -> 202 `{run_ref}`. MCP: `bot.resident.set` (`remove`, `run_now` flags).
- The scheduler tick starts a run (`trigger: "resident"`) for each due bot with no active run. Results stay `unseen_done` until settled.
- Errors: `invalid_argument`, `resident_not_configured`, `bot_archived`.

## Result inbox
- `GET /v1/inbox?state=unread|all&kind=run_result|artifact|approval|todo_review&limit=` -> `{items, unread, by_kind, total}`.
- Item (`lares.inbox_item.v1`): `{item_id: "<kind>:<ref>", kind, title, summary, severity, read, needs_decision, bot_ref?, run_ref?, target, url, created_at}`.
- `POST /v1/inbox/read` `{item_ids?: string[], all?: boolean, read?: boolean (default true)}` -> `{marked, skipped:[{item_id, reason}]}`. Run items go through triage settle, artifacts set `seen_at`. Approvals and todo reviews are skipped with `needs_decision`.
- MCP: `inbox.list`, `inbox.mark_read`. `Artifact.seen_at` is also settable via `PATCH` artifact `{seen: boolean}`.

## Notifications
- `GET /v1/notices?unread_only=&limit=` -> `{notices, unread, total}`. `POST /v1/notices/read` `{ids?|all?, read?}`.
- Envelope additions: `severity (info|success|warning|critical)`, `read`/`read_at`, `bot_ref`, `run_ref`, `url`, `created_at`; categories `run_result|resident_result|bot_lifecycle`.
- A resident run finishing emits `resident.run_completed` (push title "常驻 Bot 有新结果" / "常驻任务出错了", url `#/bots/bot/<bot>?inbox=1`). The generic `run.status_changed` push is suppressed for resident runs. MCP: `notice.list`, `notice.mark_read`.

## Lifecycle (soft retirement)
- Bot projections now carry `last_active_at`, `lifecycle (active|idle|stale|archived)`, `success_rate (30d, null if none)`, `runs_30d`, `archived_at?`. Thresholds: `LARES_BOT_IDLE_DAYS` (3), `LARES_BOT_STALE_DAYS` (14).
- `GET /v1/bot-lifecycle?lifecycle=&sort=activity|success|name` -> `{bots, counts}`.
- `POST /v1/bots/:ref/archive` / `restore` (idempotent; `replayed` flag). MCP: `bot.archive`, `bot.restore`. Nothing is ever auto-deleted.
- Errors: `bot_busy` (active runs), `steward_bot_in_use`.

## Teams
- `GET /v1/teams/overview?state=&lifecycle=&role=&min_success_rate=&sort=` -> teams with `member_vitals` and `health`. MCP: `team.overview`.
- `GET /v1/teams/recommend?team_ref=&role=&q=&limit=` -> ranked candidates (suggestion only). MCP: `team.recommend`.
