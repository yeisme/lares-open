status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Frontend Phase 3 contract: agent panes, workspace, stats

Auth: `x-user-ref` header as elsewhere. Mutations accept `Idempotency-Key`.
Errors: `{error:{code,message}}`; 400 invalid_argument, 404 not_found (also for other owners), 409 pane_limit / idempotency conflict, 423 device_locked.

## Agent panes

New `PANE_KINDS`: `agent_markdown`, `agent_table`, `agent_chart`, `agent_file_tree`, `agent_webapp`.
`GET /v1/panes/thread` deck now also returns `agent_panes: AgentPane[]`; the first agent pane is `recommended_pane` when nothing else is derived.

| Route | Purpose |
|---|---|
| `GET /v1/panes/agent?thread_kind=bot\|team&thread_ref=&include_archived=` | `{panes}` ordered pinned first, then `order` |
| `POST /v1/panes/agent` | set/update. Body `{thread_kind, thread_ref, kind, title?, content, pane_id?, pinned?}`. 201 on create, 200 on idempotent replay |
| `POST /v1/panes/agent/layout` | body `{thread_kind, thread_ref, order?, pinned?, unpinned?, archive?}` (pane id arrays), returns `{panes}` |
| `GET /v1/panes/workspace/:bot_ref?path=` | read-only virtual dir over the bot's artifacts: root = collections, `path=<collection>` = files (max 100 entries, `truncated`) |
| `GET /v1/panes/workspace/:bot_ref/file?path=<collection>/<artifact_ref>` | text kinds only, 64 KiB cap; non-text returns `readable:false` with metadata |

Content shapes (`kind` -> `content`):
- `agent_markdown`: string or `{markdown}`; max 64 KiB. HTML tags, `javascript:` links and secrets are stripped/redacted.
- `agent_table`: `{columns: string[], rows: any[][]}`; max 200 rows. Stored as-is minus HTML.
- `agent_chart`: `{type: line|bar|pie|scatter|area..., x?, series:[{name,data}]}`. Render with ECharts; the server validates the type.
- `agent_file_tree`: `{path}`; fetch via the workspace routes.
- `agent_webapp`: `{site_ref}`; render in the existing sandboxed iframe.

Pane record: `{schema:'assistant.agent_pane.v1', pane_id, kind, title, content, pinned, order, state:'active'|'archived', set_by, sanitized:{stripped_html,redacted_secrets}, revision, created_at, updated_at}`.
Limits: 12 active panes per thread, 200 per owner. Events: `pane.agent.set`, `pane.agent.layout`.

## Stats

- `GET /v1/stats/rollup?range=7d|30d` (schema `assistant.usage_rollup.v1`). Compat: only handled when `range` is present; the legacy `?days=` form still returns `assistant.stats_rollup.v1`.
  Response: `{range, since, generated_at, active_time_basis, total, per_bot[], per_runtime[], daily[]}`. Each bucket: `input_tokens, output_tokens, cache_tokens, reasoning_tokens, cost_minor, cost_unknown_entries, currency, runs, completed, failed, success_rate (null if none finished), active_ms, queue_ms_avg`. `daily` has exactly 7/30 UTC-day entries (zero-filled).
  `active_ms` is approximate (`run_timestamps_approx`): run duration, capped at 24 h per run.
- `GET /v1/stats/swimlane?from=&to=&bot_ref=&include_steps=true` (schema `assistant.swimlane.v1`). Default window is the last 24 h, max 14 days. `lanes[{bot_ref, display_name, intervals[{run_ref,start,end|null,duration_ms,status,todo_ref,team_ref,steps?}]}]`; `end:null` means still running. 200 intervals per lane, 2000 total (`truncated`).

## MCP actions (pa.execute)

`pane.set`, `pane.layout`, `pane.list`, `workspace.list`, `workspace.read`, `stats.rollup`, `stats.swimlane`; params mirror the HTTP bodies/queries (workspace uses `bot_ref`, `path`).
Pane writes via MCP are recorded with `set_by.kind = 'agent'`.
