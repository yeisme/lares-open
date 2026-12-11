import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';
import { queueFor } from '../src/queue/service.js';
import { botMustWait } from '../src/queue/limits.js';
import { bulkDispatch, botCapacity, suggestAssignees } from '../src/queue/assign.js';

const owner = 'yeisme';
const prev = process.env.PA_ASYNC_WORKER;
beforeAll(() => { process.env.PA_ASYNC_WORKER = 'true'; });
afterAll(() => { if (prev === undefined) delete process.env.PA_ASYNC_WORKER; else process.env.PA_ASYNC_WORKER = prev; });

const fresh = () => createSeededControlPlane(undefined, owner);
const newBot = (c: ReturnType<typeof fresh>, name: string) => c.createBot(owner, { display_name: name }, `k-${name}`).bot.bot_ref;
const code = async (fn: () => unknown) => { try { await fn(); } catch (e) { return (e as { code?: string }).code ?? 'error'; } return 'no_error'; };

describe('queue concurrency', () => {
  test('defaults and set concurrency validation', async () => {
    const c = fresh();
    const q = queueFor(c);
    const ref = newBot(c, 'A');
    const lane = q.lane(owner, ref);
    expect(lane.max_concurrent_runs).toBe(1);
    expect(lane.queue_limit).toBe(8);
    const next = await q.setConcurrency(owner, ref, { max_concurrent_runs: 3, queue_limit: 20 });
    expect(next.max_concurrent_runs).toBe(3);
    expect(next.queue_limit).toBe(20);
    expect(await code(() => q.setConcurrency(owner, ref, { max_concurrent_runs: 9 }))).toBe('invalid_argument');
    expect(await code(() => q.setConcurrency(owner, ref, {}))).toBe('invalid_argument');
    expect(await code(() => q.setConcurrency(owner, 'bot_missing', { max_concurrent_runs: 2 }))).toBe('not_found');
  });

  test('pause makes bot wait; resume clears it', async () => {
    const c = fresh();
    const q = queueFor(c);
    const ref = newBot(c, 'B');
    expect(botMustWait(c.store, owner, ref)).toBe(false);
    await q.setPaused(owner, ref, true);
    expect(botMustWait(c.store, owner, ref)).toBe(true);
    expect(botCapacity(c, owner, ref).free_slots).toBe(0);
    await q.setPaused(owner, ref, false);
    expect(botMustWait(c.store, owner, ref)).toBe(false);
  });

  test('global cap validation and lanes payload', () => {
    const c = fresh();
    const q = queueFor(c);
    expect(q.setGlobal(owner, 4).global_max_concurrent_runs).toBe(4);
    expect(q.lanes(owner).global.max_concurrent_runs).toBe(4);
    expect(() => q.setGlobal(owner, 0)).toThrow();
    expect(q.setGlobal(owner, null).global_max_concurrent_runs).toBeNull();
  });

  test('reorder/cancel reject non-queued runs', async () => {
    const c = fresh();
    const q = queueFor(c);
    expect(await code(() => q.reorder(owner, 'run_missing', { position: 'front' }))).toBe('not_found');
    expect(await code(() => q.cancelQueued(owner, 'run_missing'))).toBe('not_found');
  });

  test('bulk dispatch validates input and skips bad todos', async () => {
    const c = fresh();
    const ref = newBot(c, 'C');
    expect(await code(() => bulkDispatch(c, owner, { todo_refs: [], assignee: { kind: 'bot', ref } , idempotency_key: 'k'}))).toBe('invalid_argument');
    expect(await code(() => bulkDispatch(c, owner, { todo_refs: ['t'], assignee: { kind: 'bot', ref } }))).toBe('idempotency_key_required');
    const out = await bulkDispatch(c, owner, { todo_refs: ['todo_missing'], assignee: { kind: 'bot', ref }, idempotency_key: 'k2' });
    expect(out.dispatched).toHaveLength(0);
    expect(out.skipped).toHaveLength(1);
  });

  test('suggest assignees ranks available bots first and flags paused', async () => {
    const c = fresh();
    const a = newBot(c, 'Free');
    const b = newBot(c, 'Paused');
    await queueFor(c).setPaused(owner, b, true);
    const { todo } = c.todos.create(owner, { title: 't', tags: ['x'] }, 'sug_todo');
    const res = suggestAssignees(c, owner, todo.todo_ref, 20);
    const ra = res.suggestions.find((s) => s.bot_ref === a)!;
    const rb = res.suggestions.find((s) => s.bot_ref === b)!;
    expect(ra.available).toBe(true);
    expect(rb.available).toBe(false);
    expect(res.suggestions.indexOf(ra)).toBeLessThan(res.suggestions.indexOf(rb));
  });
});
