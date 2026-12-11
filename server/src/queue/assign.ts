import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeBotVitals } from '../resident/vitals.js';
import type { TodoItem } from '../todo-types.js';
import { botConcurrencyCap, botQueueLimit, isActiveRun, isQueuedRun, runBotRef } from './limits.js';

const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const RUN_ACTIVE = new Set(['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required']);
const REASSIGNABLE = new Set(['open', 'doing', 'blocked', 'unknown']);
const DISPATCHABLE = new Set(['open', 'blocked']);
const MAX_BULK = 20;

export type Assignee = { kind: 'bot' | 'team'; ref: string };

export function parseAssignee(v: unknown): Assignee {
  const a = v as { kind?: unknown; ref?: unknown } | null;
  if (!a || (a.kind !== 'bot' && a.kind !== 'team') || typeof a.ref !== 'string' || !a.ref) throw invalid('assignee must be {kind: "bot"|"team", ref}.');
  return { kind: a.kind, ref: a.ref };
}

/** Remaining slots before a bot refuses new work: free run slots + free queue room. */
export function botCapacity(control: ControlPlane, owner: string, botRef: string) {
  const bot = control.store.bots.get(botRef);
  if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
  let running = 0;
  let queued = 0;
  for (const r of control.store.runs.values()) {
    if (r.owner_ref !== owner || !RUN_ACTIVE.has(r.status) || runBotRef(control.store, r) !== botRef) continue;
    if (isQueuedRun(r)) queued++; else if (isActiveRun(r)) running++;
  }
  const free_slots = bot.queue_paused ? 0 : Math.max(0, botConcurrencyCap(bot) - running);
  const queue_room = Math.max(0, botQueueLimit(bot) - queued);
  return { running, queued, free_slots, queue_room, room: free_slots + queue_room };
}

export async function reassignTodo(control: ControlPlane, owner: string, todoRef: string, input: { assignee?: unknown; cancel_previous?: unknown; cancel_running?: unknown; idempotency_key?: string }) {
  control.assertWritable();
  if (!input.idempotency_key) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Todo reassign requires an Idempotency-Key.');
  const store = control.store;
  const scope = `${owner}:todo:${todoRef}:reassign:${input.idempotency_key}`;
  const todos = control.todos;
  const prior = store.mutationIdempotency.get(scope);
  if (prior) return { ...(prior.result as object), replayed: true, todo: todos.get(owner, todoRef) };
  const assignee = parseAssignee(input.assignee);
  const todo = todos.get(owner, todoRef);
  if (todo.kind !== 'task') throw invalid('Only task todos can be reassigned.');
  if (!REASSIGNABLE.has(todo.status)) throw new ControlPlaneApiError(409, 'invalid_transition', `Cannot reassign a todo that is ${todo.status}.`);
  if (assignee.kind === 'bot' && botCapacity(control, owner, assignee.ref).room <= 0) {
    throw new ControlPlaneApiError(409, 'queue_capacity_exceeded', 'Target bot is at its concurrency and queue limit.', true, 'pick_other_bot');
  }
  let previous: { run_ref: string; action: 'cancelled' | 'detached' } | undefined;
  const prev = todo.run_ref ? store.runs.get(todo.run_ref) : undefined;
  if (prev && RUN_ACTIVE.has(prev.status)) {
    const cancelQueued = input.cancel_previous !== false && isQueuedRun(prev);
    const cancelRunning = input.cancel_running === true && !isQueuedRun(prev);
    if (cancelQueued || cancelRunning) {
      await control.stopRun(owner, prev.ref);
      previous = { run_ref: prev.ref, action: 'cancelled' };
    } else previous = { run_ref: prev.ref, action: 'detached' };
  }
  todo.status = 'open';
  delete todo.run_ref;
  todo.review_needed = false;
  const updated = todos.update(owner, todoRef, { assignee }, String(todo.revision));
  const result = await todos.dispatch(owner, todoRef, `reassign:${input.idempotency_key}`);
  const out = { assignee, previous_run: previous ?? null, run_ref: result.run_ref, status: String((result as { status?: string }).status ?? result.admission_status) };
  store.mutationIdempotency.set(scope, { digest: todoRef, result: out });
  store.emit('todo.reassigned', todoRef, { todo_ref: todoRef, owner_ref: owner }, { assignee, previous_run: previous ?? null, run_ref: result.run_ref });
  return { ...out, replayed: false, todo: updated.todo_ref === todoRef ? todos.get(owner, todoRef) : updated };
}

export async function bulkDispatch(control: ControlPlane, owner: string, input: { todo_refs?: unknown; assignee?: unknown; idempotency_key?: string }) {
  control.assertWritable();
  if (!input.idempotency_key) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Bulk dispatch requires an Idempotency-Key.');
  if (!Array.isArray(input.todo_refs) || !input.todo_refs.length || input.todo_refs.length > MAX_BULK || input.todo_refs.some((r) => typeof r !== 'string')) {
    throw invalid(`todo_refs must be 1..${MAX_BULK} strings.`);
  }
  const assignee = parseAssignee(input.assignee);
  const dispatched: { todo_ref: string; run_ref: string; status: string }[] = [];
  const skipped: { todo_ref: string; reason: string }[] = [];
  for (const ref of input.todo_refs as string[]) {
    if (assignee.kind === 'bot' && botCapacity(control, owner, assignee.ref).room <= 0) { skipped.push({ todo_ref: ref, reason: 'queue_full' }); continue; }
    try {
      const todo: TodoItem = control.todos.get(owner, ref);
      if (!DISPATCHABLE.has(todo.status)) { skipped.push({ todo_ref: ref, reason: 'invalid_status' }); continue; }
      if (todo.assignee?.kind !== assignee.kind || todo.assignee?.ref !== assignee.ref) control.todos.update(owner, ref, { assignee }, String(todo.revision));
      const r = await control.todos.dispatch(owner, ref, `bulk:${input.idempotency_key}:${ref}`);
      dispatched.push({ todo_ref: ref, run_ref: r.run_ref, status: String((r as { status?: string }).status ?? r.admission_status) });
    } catch (e) {
      skipped.push({ todo_ref: ref, reason: e instanceof ControlPlaneApiError ? e.code : 'error' });
    }
  }
  return { assignee, dispatched, skipped };
}

export function suggestAssignees(control: ControlPlane, owner: string, todoRef: string, limit = 5) {
  const todo = control.todos.get(owner, todoRef);
  const tags = new Set(todo.tags);
  const rows = [...control.store.bots.values()].filter((b) => b.owner_ref === owner && !b.archived_at).map((bot) => {
    const cap = botCapacity(control, owner, bot.bot_ref);
    const vitals = computeBotVitals(control.store, bot);
    const reasons: string[] = [];
    let score = 50;
    const maxRuns = botConcurrencyCap(bot);
    const load = (cap.running + cap.queued) / (maxRuns + botQueueLimit(bot));
    score -= Math.round(load * 40);
    if (cap.free_slots > 0) { score += 15; reasons.push('有空闲并行名额'); } else if (cap.queue_room > 0) reasons.push('需排队');
    if (vitals.success_rate !== null) { score += Math.round(vitals.success_rate * 20); reasons.push(`近 30 天成功率 ${Math.round(vitals.success_rate * 100)}%`); }
    if (vitals.lifecycle === 'stale') { score -= 15; reasons.push('长期不活跃'); }
    else if (vitals.lifecycle === 'active') score += 5;
    let affinity = 0;
    if (tags.size) for (const r of control.store.runs.values()) if (r.owner_ref === owner && runBotRef(control.store, r) === bot.bot_ref && r.status === 'completed' && r.dispatched_by?.kind === 'todo' && control.store.todos.get(r.dispatched_by.ref ?? '')?.tags.some((t) => tags.has(t))) affinity++;
    if (affinity) { score += Math.min(15, affinity * 5); reasons.push(`做过 ${affinity} 个同标签任务`); }
    const available = !bot.queue_paused && cap.room > 0;
    if (bot.queue_paused) reasons.push('队列已暂停');
    if (cap.room <= 0) reasons.push('并行与队列已满');
    return { bot_ref: bot.bot_ref, display_name: bot.display_name, score: Math.max(0, score), available, lifecycle: vitals.lifecycle, success_rate: vitals.success_rate, running: cap.running, queued: cap.queued, max_concurrent_runs: maxRuns, queue_limit: botQueueLimit(bot), reasons };
  });
  rows.sort((a, b) => Number(b.available) - Number(a.available) || b.score - a.score || a.display_name.localeCompare(b.display_name));
  return { todo_ref: todoRef, current: todo.assignee ?? null, suggestions: rows.slice(0, Math.max(1, Math.min(limit, 20))) };
}
