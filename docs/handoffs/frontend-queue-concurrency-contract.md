status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Queue / concurrency contract

Queueing is active only when `PA_ASYNC_WORKER=true`. Errors use `{code, message}`; mutating todo routes require `Idempotency-Key`.

## Bot fields (`projectBot`)
`queue.max_queued_runs`, `max_concurrent_runs` (1..8, default 1), `queue_paused`. `BotProfile.queue_limit` 1..64, default 8.

## HTTP
- `GET /v1/queue` — existing payload plus `lanes`, `global`, `limits`.
- `GET /v1/queue/lanes` — `{lanes:[{bot_ref, display_name, max_concurrent_runs, queue_limit, paused, running[], queued[], free_slots, queue_room}], global:{max_concurrent_runs|null, active_runs}, limits:{max_bot_concurrency, max_bot_queue_limit, priorities}}`. Run item: `{run_ref,status,queue_state,priority,enqueued_at,created_at,todo_ref}`.
- `PUT /v1/queue/settings` `{global_max_concurrent_runs: 1..64|null}`.
- `PUT /v1/bots/:ref/concurrency` `{max_concurrent_runs?, queue_limit?}` -> lane.
- `POST /v1/bots/:ref/queue/pause|resume` -> lane (resume drains).
- `POST /v1/runs/:ref/queue/reorder` `{priority?: 100|80|70|40|20, position?: 'front'|'back'}` -> run item.
- `POST /v1/runs/:ref/queue/cancel` -> run item.
- `POST /v1/todos/:ref/reassign` `{assignee:{kind,ref}, cancel_previous?=true, cancel_running?=false}` -> `{assignee, previous_run:{run_ref,action:'cancelled'|'detached'}|null, run_ref, status, replayed, todo}`.
- `POST /v1/todos/bulk-dispatch` `{todo_refs[<=20], assignee}` -> `{assignee, dispatched[], skipped[{todo_ref,reason}]}`; reasons: `queue_full`, `invalid_status`, or an error code.
- `GET /v1/todos/:ref/suggest-assignees?limit=` -> `{todo_ref, current, suggestions:[{bot_ref, display_name, score, available, lifecycle, success_rate, running, queued, max_concurrent_runs, queue_limit, reasons[]}]}`.

## MCP actions
`queue.lanes`, `queue.set_concurrency`, `queue.pause`, `queue.resume`, `queue.reorder`, `queue.cancel`, `todo.reassign` (idempotent), `todo.bulk_dispatch` (idempotent), `todo.suggest_assignees`.

## Errors
`invalid_argument` 400, `not_found` 404, `not_queued` 409 (reorder/cancel non-queued), `queue_capacity_exceeded` 409 (reassign target full), `invalid_transition` 409, `idempotency_key_required` 400.

## Events
`bot.updated`, `queue.settings_updated`, `run.queue_reordered`, `run.queue_cancelled`, `todo.reassigned`.
