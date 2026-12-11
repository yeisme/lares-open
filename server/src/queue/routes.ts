import type { ControlPlane } from '../core.js';
import { bulkDispatch, reassignTodo, suggestAssignees } from './assign.js';
import { queueFor } from './service.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const BOT_ROUTE = /^\/v1\/bots\/([^/]+)\/(concurrency|queue\/pause|queue\/resume)$/;
const RUN_ROUTE = /^\/v1\/runs\/([^/]+)\/queue\/(reorder|cancel)$/;
const TODO_ROUTE = /^\/v1\/todos\/([^/]+)\/(reassign|suggest-assignees)$/;

/** Per-bot concurrency, queue control, todo reassign / bulk dispatch / assignee suggestions. */
export async function dispatchQueueRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const svc = queueFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };
  const key = request.headers.get('idempotency-key') ?? undefined;

  if (m === 'GET' && p === '/v1/queue/lanes') return json(svc.lanes(owner));
  if (m === 'PUT' && p === '/v1/queue/settings') {
    const b = await body();
    return json(svc.setGlobal(owner, b.global_max_concurrent_runs === undefined ? null : b.global_max_concurrent_runs));
  }
  if (m === 'POST' && p === '/v1/todos/bulk-dispatch') {
    const b = await body();
    return json(await bulkDispatch(control, owner, { todo_refs: b.todo_refs, assignee: b.assignee, idempotency_key: key }), 202);
  }

  const bot = BOT_ROUTE.exec(p);
  if (bot) {
    const ref = decodeURIComponent(bot[1]!);
    if (m === 'PUT' && bot[2] === 'concurrency') return json(await svc.setConcurrency(owner, ref, await body()));
    if (m === 'POST' && bot[2] === 'queue/pause') return json(await svc.setPaused(owner, ref, true));
    if (m === 'POST' && bot[2] === 'queue/resume') return json(await svc.setPaused(owner, ref, false));
  }
  const run = RUN_ROUTE.exec(p);
  if (run && m === 'POST') {
    const ref = decodeURIComponent(run[1]!);
    if (run[2] === 'reorder') return json(svc.reorder(owner, ref, await body()));
    return json(await svc.cancelQueued(owner, ref));
  }
  const todo = TODO_ROUTE.exec(p);
  if (todo) {
    const ref = decodeURIComponent(todo[1]!);
    if (m === 'POST' && todo[2] === 'reassign') {
      const b = await body();
      return json(await reassignTodo(control, owner, ref, { assignee: b.assignee, cancel_previous: b.cancel_previous, cancel_running: b.cancel_running, idempotency_key: key }), 202);
    }
    if (m === 'GET' && todo[2] === 'suggest-assignees') {
      const limit = url.searchParams.get('limit');
      return json(suggestAssignees(control, owner, ref, limit ? Number(limit) : undefined));
    }
  }
  return undefined;
}
