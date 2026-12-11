import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { ControlPlaneApiError } from '../src/errors.js';
import { RunCheckpointStore, type CheckpointInput } from '../src/run-kernel/checkpoint.js';
import { dispatchCheckpointRoutes } from '../src/run-kernel/checkpoint-routes.js';
import { compactContext, type ContextMessage } from '../src/run-kernel/context-compactor.js';
import { deriveChildBudget, LoopAndBudgetGuard, type RunBudget } from '../src/runtime/loop-guard.js';

const alice = 'owner:a';
const run = 'run:%_1';
function snapshot(step: number, owner_ref = alice): CheckpointInput {
  return { owner_ref, run_ref: run, step, messages_snapshot: [{ role: 'user', content: 'task ' + step }],
    tool_ledger: [{ name: 'lookup', status: 'ok', turn: step }], scratchpad: { done: [step] },
    token_usage: { input: 20, output: null } };
}
const budget: RunBudget = { correlation_id: 'trace-1', max_steps: 16, max_tokens: 1000, max_cost_usd: 2, max_wall_ms: 1000 };
const usage = { tokens: 9, cost_usd: 0.25 };
const failure = { name: 'lookup', args: { x: 1, y: 2 }, status: 'error' as const };

async function storeContract(store: RunCheckpointStore) {
  const latest = await store.save(snapshot(12));
  const first = await store.save(snapshot(2));
  await store.save(snapshot(55, 'bob'));
  const key = first.checkpoint_ref;
  expect((await store.list(alice, run)).map(c => c.step)).toEqual([12, 2]);
  expect(await store.get('bob', run, key)).toBeNull();
  expect(await store.get(alice, 'different-run', key)).toBeNull();
  expect(await store.resumeFromLatest('eve', run)).toBeNull();
  expect(await store.forkFromCheckpoint('bob', run, key)).toBeNull();
  expect(await store.resumeFromLatest(alice, run)).toEqual({ checkpoint: latest, next_step: 13 });
  const retry = await Promise.all([store.save(snapshot(2)), store.save(snapshot(2))]);
  expect(retry).toEqual([first, first]);
  const racers = await Promise.allSettled([store.save(snapshot(3)), store.save({ ...snapshot(3), scratchpad: 'other' })]);
  expect(racers.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(racers.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'checkpoint_conflict' } });
  const child = (await store.forkFromCheckpoint(alice, run, key, 'retry-1'))!;
  expect(child.run_ref).not.toBe(run);
  expect(child).toMatchObject({ ...snapshot(0), run_ref: child.run_ref, messages_snapshot: first.messages_snapshot,
    tool_ledger: first.tool_ledger, scratchpad: first.scratchpad, forked_from: { run_ref: run, checkpoint_ref: key, step: 2 } });
  await store.save({ ...snapshot(1), run_ref: child.run_ref });
  expect(await store.forkFromCheckpoint(alice, run, key, 'retry-1')).toEqual(child);
  await expect(store.forkFromCheckpoint(alice, run, latest.checkpoint_ref, 'retry-1')).rejects.toMatchObject({ code: 'checkpoint_conflict' });
  expect((await store.resumeFromLatest(alice, child.run_ref))?.next_step).toBe(2);
  first.messages_snapshot.length = 0;
  expect(await store.get(alice, run, key)).toMatchObject(snapshot(2));
  expect(await store.get(alice, child.run_ref, child.checkpoint_ref)).toMatchObject({ messages_snapshot: snapshot(2).messages_snapshot });
  return child;
}

describe('immutable step checkpoints', () => {
  test('in-memory save, owner isolation, replay, conflict, resume and fork', async () => {
    await storeContract(new RunCheckpointStore());
  });
  test('disk PGlite preserves the parent, independent fork and partial guard window after reopen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lares-step-'));
    let db = await createPgliteAssistantDb(dir);
    try {
      await migrateAssistantDb(db.db);
      const store = new RunCheckpointStore(db.db);
      const child = await storeContract(store);
      const guard = new LoopAndBudgetGuard(budget, () => 0);
      for (let i = 0; i < 2; i++) guard.recordStep({ ...usage, tools: [failure] });
      const saved = await store.save({ ...snapshot(15), guard_state: guard.snapshot() });
      await db.close();
      db = await createPgliteAssistantDb(dir);
      const reopened = new RunCheckpointStore(db.db);
      expect(await reopened.resumeFromLatest(alice, run)).toEqual({ next_step: 16, checkpoint: saved });
      expect(await reopened.get(alice, child.run_ref, child.checkpoint_ref)).toEqual(child);
      const restored = LoopAndBudgetGuard.restore((await reopened.get(alice, run, saved.checkpoint_ref))!.guard_state!, () => 10);
      expect(restored.recordStep({ ...usage, tools: [failure] })).toMatchObject({ status: 'blocked', reason: 'loop_detected', usage: { steps: 3, wall_ms: 10 } });
    } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
  }, 30_000);
});

const call = (id: string) => ({ id, type: 'function' as const, function: { name: 'lookup', arguments: '{}' } });
const result = (id: string, text = 'done'): ContextMessage => ({ role: 'tool', tool_call_id: id, name: 'lookup', content: text });
const system: ContextMessage = { role: 'system', content: 'system prompt' };
const skill: ContextMessage = { role: 'user', source: 'skill', content: 'injected skill' };

describe('75% context window', () => {
  test('exact threshold passes through, one more token compacts; accepts a model token counter', () => {
    const countTokens = (m: readonly ContextMessage[]) => m.reduce((n, entry) => n + String(entry.content).length, 0);
    const history: ContextMessage[] = [{ role: 'assistant', content: 'x'.repeat(299) }, { role: 'user', content: '?' }];
    const equal = compactContext(history, { model_window: 400, countTokens });
    expect(equal).toMatchObject({ messages: history, tokens_before: 300, tokens_after: 300, compression_ratio: 1, over_budget: false });
    history[0] = { role: 'assistant', content: 'x'.repeat(300) };
    const above = compactContext(history, { model_window: 400, countTokens });
    expect(above.tokens_before).toBe(301);
    expect(above.tokens_after).toBe(countTokens(above.messages));
    expect(above.compression_ratio).toBe(above.tokens_after / 301);
    expect(above.over_budget).toBe(false);
    expect(above.messages.at(-1)).toEqual(history.at(-1));
  });
  test('preserves pinned messages, complete parallel call groups and the last two tool rounds', () => {
    const tail: ContextMessage[] = [{ role: 'assistant', content: null, tool_calls: [call('a'), call('b')] }, result('b'), result('a'),
      { role: 'assistant', content: null, tool_calls: [call('c')] }, result('c'), { role: 'assistant', content: 'final answer' }];
    const prompt: ContextMessage = { role: 'user', content: 'current question' };
    const history: ContextMessage[] = [system, { role: 'assistant', content: null, tool_calls: [call('prior')] },
      result('prior', 'old evidence '.repeat(900)), skill, prompt, ...tail];
    const compressed = compactContext(history, { model_window: 1300, recent_tool_rounds: 2 });
    expect(compressed.messages.filter(m => m.source !== 'context_ledger')).toEqual([system, skill, prompt, ...tail]);
    const ledger = compressed.messages.find(m => m.source === 'context_ledger')!;
    expect(ledger.role).toBe('assistant');
    expect(JSON.parse(String(ledger.content))).toMatchObject({ messages: 2, tool_calls: 1, tool_results: 1 });
    expect(String(ledger.content)).toContain('old evidence');
    expect(compressed.tokens_before).toBeGreaterThan(975);
    expect(compressed.tokens_after).toBeLessThanOrEqual(975);
    const next = compactContext([...compressed.messages, { role: 'assistant', content: 'more '.repeat(800) }, prompt], { model_window: 1300, recent_tool_rounds: 0 });
    const ledgers = next.messages.filter(m => m.source === 'context_ledger');
    expect(ledgers).toHaveLength(1);
    expect(JSON.parse(String(ledgers[0].content))).toMatchObject({ tool_calls: 4, tool_results: 4 });
    expect(history[2]).toEqual(result('prior', 'old evidence '.repeat(900)));
  });
  test('reports oversize mandatory pins and leaves empty context intact', () => {
    const pinned = compactContext([system, skill], { model_window: 10 });
    expect(pinned).toMatchObject({ messages: [system, skill], over_budget: true, compression_ratio: 1 });
    expect(compactContext([], { model_window: 100 })).toMatchObject({ messages: [], tokens_after: 0, compression_ratio: 1 });
  });
  test('long ordinary history after the last tool round remains compressible', () => {
    const pair: ContextMessage[] = [{ role: 'assistant', content: null, tool_calls: [call('last')] }, result('last')];
    const current: ContextMessage = { role: 'user', content: 'continue' };
    const history: ContextMessage[] = [...pair, { role: 'user', content: 'past question' },
      { role: 'assistant', content: 'old response '.repeat(800) }, current];
    const compressed = compactContext(history, { model_window: 700 });
    expect(compressed.messages.filter(m => m.source !== 'context_ledger')).toEqual([...pair, current]);
    expect(compressed.over_budget).toBe(false);
  });
});

describe('loop and budget guard', () => {
  test('only consecutive matching failures trip; key order is immaterial and the decision is sticky', () => {
    const guard = new LoopAndBudgetGuard({ ...budget, max_cost_usd: 4 }, () => 0);
    const step = (tools = [failure]) => guard.recordStep({ ...usage, tools });
    step(); step(); step([]);
    step(); step();
    expect(guard.recordStep({ ...usage, tools: [{ ...failure, status: 'ok' }] }).status).toBe('running');
    expect(step().status).toBe('running');
    expect(step().status).toBe('running');
    const blocked = step([{ ...failure, args: { y: 2, x: 1 } }]);
    expect(blocked).toMatchObject({ status: 'blocked', reason: 'loop_detected', pattern: 'repeated_failure' });
    expect(step()).toEqual(blocked);
    expect(LoopAndBudgetGuard.restore(guard.snapshot(), () => 0).status()).toEqual(blocked);
  });
  test('A/B requires three complete cycles with matching arguments and slides past unrelated calls', () => {
    const guard = new LoopAndBudgetGuard(budget, () => 0);
    const step = (x: number) => guard.recordStep({ tokens: 1, cost_usd: 0, tools: [{ name: 'lookup', args: { x }, status: 'ok' }] });
    for (const x of [0, 1, 0, 2, 1, 2, 1, 2]) expect(step(x).status).toBe('running');
    expect(step(1)).toMatchObject({ status: 'blocked', reason: 'loop_detected', pattern: 'oscillation', usage: { steps: 9 } });
  });
  for (const [limit, cap] of [['max_steps', 1], ['max_tokens', 9], ['max_cost_usd', 0.25]] as const) {
    test(limit + ' allows equality, blocks excess and keeps progress', () => {
      const guard = new LoopAndBudgetGuard({ ...budget, [limit]: cap }, () => 0);
      expect(guard.recordStep(usage).status).toBe('running');
      const blocked = guard.recordStep(usage);
      expect(blocked).toMatchObject({ status: 'blocked', reason: 'budget_exceeded', limit, usage: { steps: 2, tokens: 18, cost_usd: 0.5 } });
      expect(guard.recordStep(usage)).toEqual(blocked);
      expect(() => deriveChildBudget(guard, 1)).toThrow();
    });
  }
  test('idle wall time uses the original deadline through restore and child handoff', () => {
    let time = 100;
    const clock = () => time;
    const guard = new LoopAndBudgetGuard(budget, clock);
    guard.recordStep(usage);
    time += 100;
    const childCaps = deriveChildBudget(guard, 1);
    expect(childCaps).toMatchObject({ depth: 1, correlation_id: budget.correlation_id, max_steps: 15,
      max_tokens: 991, max_cost_usd: 1.75, max_wall_ms: 900, deadline_ms: 1100 });
    time += 100;
    const child = new LoopAndBudgetGuard(childCaps, clock);
    child.recordStep(usage);
    const grandchild = deriveChildBudget(child, 2);
    expect(grandchild).toMatchObject({ depth: 2, correlation_id: budget.correlation_id, max_steps: 14, max_tokens: 982,
      max_cost_usd: 1.5, max_wall_ms: 800, deadline_ms: 1100 });
    expect(() => deriveChildBudget(new LoopAndBudgetGuard(grandchild, clock), 3)).toThrow();
    for (const depth of [-1, 0, 1.5, 2, NaN]) expect(() => deriveChildBudget(guard, depth)).toThrow();
    const saved = child.snapshot();
    time = 1100;
    expect(child.status().status).toBe('running');
    time++;
    expect(LoopAndBudgetGuard.restore(saved, clock).status()).toMatchObject({ status: 'blocked', reason: 'budget_exceeded', limit: 'max_wall_ms' });
    expect(guard.status()).toMatchObject({ status: 'blocked', limit: 'max_wall_ms' });
  });
  test('invalid arithmetic cannot erase usage or bypass limits', () => {
    const guard = new LoopAndBudgetGuard(budget, () => 0);
    for (const invalid of [-1, NaN, Infinity]) {
      expect(() => guard.recordStep({ ...usage, cost_usd: invalid })).toThrow();
      expect(() => new LoopAndBudgetGuard({ ...budget, max_tokens: invalid })).toThrow();
    }
    expect(guard.status().usage.steps).toBe(0);
  });
});

test('HTTP dispatcher lists both checkpoint kinds, resumes, forks once and reads owner-scoped guard status', async () => {
  const store = new RunCheckpointStore();
  const guard = new LoopAndBudgetGuard(budget);
  for (let i = 0; i < 3; i++) guard.recordStep({ ...usage, tools: [failure] });
  const source = await store.save({ ...snapshot(4), guard_state: guard.snapshot() });
  const legacy = { run_ref: run, worktree_ref: 'wt-1', checkpoints: [] };
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    try {
      return await dispatchCheckpointRoutes(req, new URL(req.url), req.headers.get('x-test-owner') ?? alice, {
        store, control: { listRunCheckpoints(owner, ref) {
          if (owner !== alice || ref !== run) throw new ControlPlaneApiError(404, 'not_found', 'Missing run.');
          return legacy;
        } }, findGuard: (owner, ref) => owner === alice && ref === 'live' ? guard : undefined,
      }) ?? new Response('unclaimed', { status: 404 });
    } catch (error) {
      if (!(error instanceof ControlPlaneApiError)) throw error;
      return Response.json({ error: error.code }, { status: error.status });
    }
  } });
  const request = (action: string, method = 'GET', body?: string, owner = alice, ref = run, key = 'http-key') =>
    fetch(new URL('/v1/runs/' + encodeURIComponent(ref) + '/' + action, server.url), {
      method, headers: { 'x-test-owner': owner, 'idempotency-key': key }, body,
    });
  try {
    const list = await request('checkpoints');
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ ...legacy, step_checkpoints: [{ checkpoint_ref: source.checkpoint_ref, step: 4 }] });
    const resume = await request('resume', 'POST');
    expect(resume.status).toBe(200);
    expect(await resume.json()).toMatchObject({ checkpoint: source, next_step: 5, guard_status: { status: 'blocked', reason: 'loop_detected' } });
    const body = JSON.stringify({ checkpoint_ref: source.checkpoint_ref, owner_ref: alice });
    const fork = await request('fork', 'POST', body);
    expect(fork.status).toBe(201);
    const forked = await fork.json();
    expect(await (await request('fork', 'POST', body)).json()).toEqual(forked);
    expect(await (await request('resume', 'POST', undefined, alice, forked.run_ref)).json()).toMatchObject({ next_step: 1,
      checkpoint: { messages_snapshot: source.messages_snapshot, forked_from: { checkpoint_ref: source.checkpoint_ref } } });
    for (const ref of [run, 'live']) expect(await (await request('guard-status', 'GET', undefined, alice, ref)).json())
      .toMatchObject({ run_ref: ref, status: 'blocked', reason: 'loop_detected' });
    await store.save({ ...snapshot(0), run_ref: 'no-guard' });
    expect(await (await request('guard-status', 'GET', undefined, alice, 'no-guard')).json()).toEqual({ run_ref: 'no-guard', status: 'unknown' });
    for (const [action, method] of [['checkpoints', 'GET'], ['fork', 'POST'], ['resume', 'POST'], ['guard-status', 'GET']]) {
      expect((await request(action, method, action === 'fork' ? body : undefined, 'bob')).status).toBe(404);
    }
    for (const invalid of ['{', 'null', '{}', '[]']) expect((await request('fork', 'POST', invalid)).status).toBe(400);
    expect((await request('fork', 'POST', body, alice, run, '')).status).toBe(400);
    expect((await request('resume')).status).toBe(405);
    expect(await (await request('checkpoints', 'POST')).text()).toBe('unclaimed');
    expect(await (await request('unrelated')).text()).toBe('unclaimed');
  } finally { await server.stop(true); }
});
