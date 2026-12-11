import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { ControlPlane, ControlPlaneApiError, FakeHermesAdapter, createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ASSISTANT_ROUTINES_SCHEMA_VERSION, migrateAssistantDb } from '../src/db/migrate.js';
import { residentFor } from '../src/resident/service.js';
import { attachRoutinesDb, routinesFor, MISSED_GRACE_MS } from '../src/routines/service.js';
import { startScheduler } from '../src/runtime/scheduler.js';
import { Store } from '../src/core.js';

const owner = 'yeisme';
const BASE = Date.parse('2026-11-26T10:00:00Z');
const MIN = 60_000;
const cronEvery = (expr = '*/5 * * * *') => ({ kind: 'cron' as const, expr, timezone: 'UTC' });

const savedEnv = process.env.LARES_ROUTINES_ENABLED;
afterEach(() => { if (savedEnv === undefined) delete process.env.LARES_ROUTINES_ENABLED; else process.env.LARES_ROUTINES_ENABLED = savedEnv; });

function setup() {
  const c = createSeededControlPlane(undefined, owner);
  const svc = routinesFor(c);
  const bot = c.createBot(owner, { display_name: `Bot-${crypto.randomUUID().slice(0, 6)}` }, `k-${crypto.randomUUID()}`).bot.bot_ref;
  const make = (over: Record<string, unknown> = {}, nowMs = BASE) =>
    svc.create(owner, { display_name: 'Nightly', prompt: 'summarise the inbox', target: { kind: 'bot', ref: bot }, triggers: [cronEvery()], ...over }, nowMs);
  /** Move a run to a terminal/other status and emit the same event the control plane does. */
  const setRun = (runRef: string, status: string) => {
    const run = c.store.runs.get(runRef)!;
    run.status = status as typeof run.status;
    c.store.emit('run.status_changed', runRef, { run_ref: runRef, owner_ref: owner }, { status });
  };
  const firings = (ref: string) => svc.firings(owner, ref).items;
  return { c, svc, bot, make, setRun, firings };
}

const code = async (fn: () => unknown) => {
  try { await fn(); } catch (err) { return (err as ControlPlaneApiError).code; }
  return 'no_error';
};

describe('routine CRUD over HTTP', () => {
  test('create, list envelope, get, optimistic PATCH, pause/resume, delete, owner isolation', async () => {
    const c = createSeededControlPlane(undefined, owner);
    const bot = c.createBot(owner, { display_name: 'HttpBot' }, 'k-http').bot.bot_ref;
    const srv = createServer(c, 0, '127.0.0.1');
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, user = owner) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-ref': user, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      const created = await call('POST', '/v1/routines', { display_name: 'Daily', prompt: 'do it', target: { kind: 'bot', ref: bot }, triggers: [{ kind: 'cron', expr: '0 9 * * 1-5', timezone: 'Asia/Shanghai' }] });
      expect(created.status).toBe(201);
      const r = (await created.json()) as { routine_ref: string; revision: number; next_fire_at: string; source: string; schema: string; overlap: string; missed: string };
      expect(r).toMatchObject({ schema: 'lares.routine.v1', revision: 1, source: 'routine', overlap: 'skip', missed: 'catch_up_once' });
      expect(r.next_fire_at).toBeTruthy();

      const list = (await (await call('GET', '/v1/routines')).json()) as { items: { routine_ref: string }[]; total: number };
      expect(list.total).toBe(list.items.length);
      expect(list.items.map((i) => i.routine_ref)).toContain(r.routine_ref);
      expect(((await (await call('GET', `/v1/routines/${r.routine_ref}`)).json()) as { routine_ref: string }).routine_ref).toBe(r.routine_ref);
      // other owners never see it
      expect((await call('GET', `/v1/routines/${r.routine_ref}`, undefined, {}, 'mallory')).status).toBe(404);
      expect(((await (await call('GET', '/v1/routines', undefined, {}, 'mallory')).json()) as { items: unknown[] }).items).toEqual([]);

      // PATCH requires If-Match and the current revision
      expect((await call('PATCH', `/v1/routines/${r.routine_ref}`, { display_name: 'X' })).status).toBe(428);
      const stale = await call('PATCH', `/v1/routines/${r.routine_ref}`, { display_name: 'X' }, { 'if-match': '99' });
      expect(stale.status).toBe(409);
      expect(((await stale.json()) as { error: { code: string } }).error.code).toBe('revision_conflict');
      const patched = await call('PATCH', `/v1/routines/${r.routine_ref}`, { display_name: 'Renamed', overlap: 'queue' }, { 'if-match': '"1"' });
      expect(patched.status).toBe(200);
      expect(await patched.json()).toMatchObject({ display_name: 'Renamed', overlap: 'queue', revision: 2 });

      const paused = (await (await call('POST', `/v1/routines/${r.routine_ref}/pause`, {})).json()) as { state: string; next_fire_at?: string };
      expect(paused.state).toBe('paused');
      expect(paused.next_fire_at).toBeUndefined();
      const resumed = (await (await call('POST', `/v1/routines/${r.routine_ref}/resume`, {})).json()) as { state: string; next_fire_at?: string };
      expect(resumed.state).toBe('active');
      expect(resumed.next_fire_at).toBeTruthy();

      const run = await call('POST', `/v1/routines/${r.routine_ref}/run`, {}, { 'idempotency-key': 'ui-1' });
      expect(run.status).toBe(202);
      const fired = (await run.json()) as { decision: string; run_ref: string };
      expect(fired.decision).toBe('fired');
      expect(c.store.runs.get(fired.run_ref)?.bot_ref).toBe(bot);
      const replay = await call('POST', `/v1/routines/${r.routine_ref}/run`, {}, { 'idempotency-key': 'ui-1' });
      expect(((await replay.json()) as { decision: string }).decision).toBe('deduped');
      const hist = (await (await call('GET', `/v1/routines/${r.routine_ref}/firings?limit=5`)).json()) as { items: { decision: string; trigger_kind: string }[]; total: number };
      expect(hist.total).toBe(1);
      expect(hist.items[0]).toMatchObject({ decision: 'fired', trigger_kind: 'manual' });

      expect((await call('DELETE', `/v1/routines/${r.routine_ref}`)).status).toBe(200);
      expect((await call('GET', `/v1/routines/${r.routine_ref}`)).status).toBe(404);
    } finally { srv.stop(true); }
  });

  test('validation errors are 400, never 500', async () => {
    const c = createSeededControlPlane(undefined, owner);
    const bot = c.createBot(owner, { display_name: 'V' }, 'k-v').bot.bot_ref;
    const srv = createServer(c, 0, '127.0.0.1');
    const post = (body: unknown) => fetch(`http://127.0.0.1:${srv.port}/v1/routines`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-ref': owner }, body: JSON.stringify(body) });
    const base = { display_name: 'n', prompt: 'p', target: { kind: 'bot', ref: bot }, triggers: [cronEvery()] };
    try {
      for (const bad of [
        { ...base, display_name: '' },
        { ...base, triggers: [{ kind: 'cron', expr: '61 * * * *', timezone: 'UTC' }] },
        { ...base, triggers: [{ kind: 'cron', expr: '* * * * *', timezone: 'Nope/Zone' }] },
        { ...base, triggers: [{ kind: 'once', at: '2001-01-01T00:00:00Z' }] },
        { ...base, overlap: 'interrupt' },
        { ...base, max_fires_per_hour: 0 },
        { ...base, triggers: [{ kind: 'event', event_type: 'chat.message_posted' }] },
        { ...base, target: { kind: 'bot', ref: 'bot_missing' } },
      ]) {
        const res = await post(bad);
        expect([400, 404]).toContain(res.status);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBeTruthy();
      }
      const raw = await fetch(`http://127.0.0.1:${srv.port}/v1/routines`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-ref': owner }, body: '{nope' });
      expect(raw.status).toBe(400);
    } finally { srv.stop(true); }
  });

  test('preview returns next 5 fires, reports invalid expressions as error, and never creates a firing', async () => {
    const c = createSeededControlPlane(undefined, owner);
    const svc = routinesFor(c);
    const srv = createServer(c, 0, '127.0.0.1');
    const prev = async (trigger: unknown) => (await (await fetch(`http://127.0.0.1:${srv.port}/v1/routines/preview`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user-ref': owner }, body: JSON.stringify({ trigger }) })).json()) as { next_fires: string[]; error?: string };
    try {
      const ok = await prev({ kind: 'cron', expr: '0 9 * * *', timezone: 'Asia/Shanghai' });
      expect(ok.next_fires).toHaveLength(5);
      expect(ok.error).toBeUndefined();
      const bad = await prev({ kind: 'cron', expr: '61 * * * *', timezone: 'UTC' });
      expect(bad.next_fires).toEqual([]);
      expect(bad.error).toMatch(/minute/);
      expect(svc.store.firings.size).toBe(0);
      expect(svc.store.routines.size).toBe(0);
    } finally { srv.stop(true); }
  });
});

describe('routine create idempotency', () => {
  test('same Idempotency-Key replays the original routine; a different payload is 409; owners are isolated', async () => {
    const c = createSeededControlPlane(undefined, owner);
    const bot = c.createBot(owner, { display_name: 'IdemBot' }, 'k-idem').bot.bot_ref;
    const srv = createServer(c, 0, '127.0.0.1');
    const body = { display_name: 'Daily', prompt: 'do it', target: { kind: 'bot', ref: bot }, triggers: [{ kind: 'cron', expr: '0 9 * * *', timezone: 'UTC' }] };
    const post = (b: unknown, key?: string, user = owner) => fetch(`http://127.0.0.1:${srv.port}/v1/routines`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-user-ref': user, ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(b),
    });
    const count = () => [...routinesFor(c).store.routines.values()].filter((r) => r.owner_ref === owner).length;
    try {
      const first = await post(body, 'rtn-key-1');
      expect(first.status).toBe(201);
      const r1 = (await first.json()) as { routine_ref: string };
      const replay = await post(body, 'rtn-key-1');
      expect(replay.status).toBe(200);
      expect(replay.headers.get('idempotent-replayed')).toBe('true');
      expect(((await replay.json()) as { routine_ref: string }).routine_ref).toBe(r1.routine_ref);
      expect(count()).toBe(1);

      const conflict = await post({ ...body, prompt: 'something else' }, 'rtn-key-1');
      expect(conflict.status).toBe(409);
      expect(((await conflict.json()) as { error: { code: string } }).error.code).toBe('idempotency_conflict');
      expect(count()).toBe(1);

      // a fresh key is a new intent; no key keeps the old non-deduped behaviour
      expect((await post(body, 'rtn-key-2')).status).toBe(201);
      expect((await post(body)).status).toBe(201);
      expect(count()).toBe(3);
      // the key is owner-scoped: another owner reusing it is not a replay of ours
      const otherBot = c.createBot('mallory', { display_name: 'M' }, 'k-m').bot.bot_ref;
      const other = await post({ ...body, target: { kind: 'bot', ref: otherBot } }, 'rtn-key-1', 'mallory');
      expect(other.status).toBe(201);
      expect(((await other.json()) as { routine_ref: string }).routine_ref).not.toBe(r1.routine_ref);
    } finally { srv.stop(true); }
  });

  test('replay after a later edit returns the current routine, not a stale copy', () => {
    const { c, svc, bot } = setup();
    const body = { display_name: 'Nightly', prompt: 'p', target: { kind: 'bot', ref: bot }, triggers: [cronEvery()] };
    const a = svc.createIdempotent(owner, body, 'k1', BASE);
    svc.patch(owner, a.routine.routine_ref, { display_name: 'Renamed' }, '1', BASE);
    const b = svc.createIdempotent(owner, body, 'k1', BASE);
    expect(b).toMatchObject({ replayed: true, routine: { routine_ref: a.routine.routine_ref, display_name: 'Renamed', revision: 2 } });
    expect(c.outbox.receipts.has(`${owner}:routines:create:k1`)).toBe(true);
  });
});

describe('kill switch', () => {
  test('LARES_ROUTINES_ENABLED=false turns the capability off, routes 503, and tick is a no-op', async () => {
    const { c, svc, make, bot } = setup();
    expect(c.capabilities(owner).features.routines_v1).toBe(true);
    const r = make();
    process.env.LARES_ROUTINES_ENABLED = 'false';
    expect(c.capabilities(owner).features.routines_v1).toBe(false);
    expect(await svc.tick(owner, BASE + 6 * MIN)).toEqual([]);
    expect(svc.store.firings.size).toBe(0);
    const srv = createServer(c, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/v1/routines`, { headers: { 'x-user-ref': owner } });
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('routines_disabled');
    } finally { srv.stop(true); }
    expect(await code(() => svc.create(owner, { display_name: 'a', prompt: 'b', target: { kind: 'bot', ref: bot }, triggers: [] }))).toBe('routines_disabled');
    delete process.env.LARES_ROUTINES_ENABLED;
    expect((await svc.tick(owner, BASE + 6 * MIN)).length).toBe(1);
    expect(r.routine_ref).toBeTruthy();
  });
});

describe('tick pipeline', () => {
  test('a due cron slot starts a run attributed to the routine and advances next_fire_at first', async () => {
    const { c, svc, make, bot, firings } = setup();
    const r = make();
    expect(r.next_fire_at).toBe('2026-11-26T10:05:00.000Z');
    expect(await svc.tick(owner, BASE + 4 * MIN)).toEqual([]); // not due yet
    const started = await svc.tick(owner, BASE + 5 * MIN + 20_000);
    expect(started).toHaveLength(1);
    const run = c.store.runs.get(started[0]!)!;
    expect(run).toMatchObject({ bot_ref: bot, trigger: 'routine', spawned_by: 'control_plane', dispatched_by: { kind: 'schedule', ref: r.routine_ref } });
    const [f] = firings(r.routine_ref);
    expect(f).toMatchObject({ decision: 'fired', trigger_kind: 'cron', run_ref: run.ref, outcome: 'running' });
    expect(f!.slot_key).toBe(`cron:${(BASE + 5 * MIN) / MIN}`);
    expect(svc.get(owner, r.routine_ref).next_fire_at).toBe('2026-11-26T10:10:00.000Z');
    // ticking again in the same minute does nothing
    expect(await svc.tick(owner, BASE + 5 * MIN + 40_000)).toEqual([]);
    expect(firings(r.routine_ref)).toHaveLength(1);
  });

  test('slot idempotency: a re-entrant tick or restart on the same slot is deduped and starts no second run', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    await svc.tick(owner, BASE + 5 * MIN + 5_000);
    const runsBefore = c.store.runs.size;
    // simulate lost next_fire_at advance (crash/rollback) -> the same slot is due again
    const rec = svc.store.routines.get(r.routine_ref)!;
    rec.next_fire_at = '2026-11-26T10:05:00.000Z';
    expect(await svc.tick(owner, BASE + 5 * MIN + 10_000)).toEqual([]);
    expect(c.store.runs.size).toBe(runsBefore);
    expect(firings(r.routine_ref)).toHaveLength(1);
    // manual keys dedupe the same way and report the original firing
    const a = await svc.runNow(owner, r.routine_ref, 'k1', BASE + 6 * MIN);
    const b = await svc.runNow(owner, r.routine_ref, 'k1', BASE + 6 * MIN);
    expect(a.decision === 'fired' || a.decision === 'skipped_overlap').toBe(true);
    expect(b).toMatchObject({ decision: 'deduped', firing_ref: a.firing_ref });
  });

  test('overlap=skip records skipped_overlap while the previous run is active and still advances', async () => {
    const { svc, make, firings } = setup();
    const r = make();
    await svc.tick(owner, BASE + 5 * MIN);
    await svc.tick(owner, BASE + 10 * MIN);
    const [latest, first] = firings(r.routine_ref);
    expect(first!.decision).toBe('fired');
    expect(latest).toMatchObject({ decision: 'skipped_overlap' });
    expect(latest!.run_ref).toBeUndefined();
    expect(svc.get(owner, r.routine_ref).next_fire_at).toBe('2026-11-26T10:15:00.000Z');
  });

  test('overlap=queue keeps at most one pending firing and starts it once the target is idle', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make({ overlap: 'queue' });
    const [first] = await svc.tick(owner, BASE + 5 * MIN);
    await svc.tick(owner, BASE + 10 * MIN);
    await svc.tick(owner, BASE + 15 * MIN);
    const hist = firings(r.routine_ref);
    expect(hist.map((f) => f.decision)).toEqual(['skipped_overlap', 'pending', 'fired']);
    expect(hist[0]!.reason).toMatch(/queue_full/);
    // still busy -> stays pending
    await svc.tick(owner, BASE + 16 * MIN);
    expect(firings(r.routine_ref).filter((f) => f.decision === 'pending')).toHaveLength(1);
    // idle -> the pending firing is started on a later tick, in place (same slot, no new row)
    setRun(first!, 'completed');
    const started = await svc.tick(owner, BASE + 17 * MIN);
    expect(started).toHaveLength(1);
    const after = firings(r.routine_ref);
    expect(after).toHaveLength(3);
    expect(after.filter((f) => f.decision === 'pending')).toHaveLength(0);
    expect(after.filter((f) => f.decision === 'fired')).toHaveLength(2);
    expect(c.store.runs.get(started[0]!)?.status).toBe('running');
  });

  test('missed=catch_up_once fires once for the latest due slot after a long sleep', async () => {
    const { svc, make, firings } = setup();
    const r = make();
    const wake = BASE + 55 * MIN + 10_000; // 10:55:10, last slot 10:55 (on time) with 10 earlier slots due
    expect(wake - (BASE + 55 * MIN)).toBeLessThan(MISSED_GRACE_MS);
    const started = await svc.tick(owner, wake);
    expect(started).toHaveLength(1);
    expect(firings(r.routine_ref)).toHaveLength(1);
    expect(firings(r.routine_ref)[0]!.slot_key).toBe(`cron:${(BASE + 55 * MIN) / MIN}`);
    expect(svc.get(owner, r.routine_ref).next_fire_at).toBe('2026-11-26T11:00:00.000Z');
  });

  test('missed beyond the grace window: catch_up_once runs once (reasoned), skip records missed_skipped', async () => {
    const a = setup();
    // a daily trigger whose slot (10:00Z) is two hours past the 5-minute grace window at wake time
    const daily = a.make({ triggers: [cronEvery('0 10 * * *')] }, BASE - 24 * 60 * MIN + MIN); // next 10:00Z today
    const wake = BASE + 2 * 60 * MIN; // 12:00, two hours late
    await a.svc.tick(owner, wake);
    const hist = a.firings(daily.routine_ref);
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ decision: 'fired', slot_key: `cron:${BASE / MIN}` });
    expect(hist[0]!.reason).toMatch(/catch_up_once: 120m late/);

    const b = setup();
    const rb = b.make({ missed: 'skip', triggers: [cronEvery('0 10 * * *')] }, BASE - 24 * 60 * MIN + MIN);
    const runsBefore = b.c.store.runs.size;
    await b.svc.tick(owner, wake);
    const hb = b.firings(rb.routine_ref);
    expect(hb).toHaveLength(1);
    expect(hb[0]).toMatchObject({ decision: 'missed_skipped' });
    expect(hb[0]!.run_ref).toBeUndefined();
    expect(b.c.store.runs.size).toBe(runsBefore);
    expect(b.svc.get(owner, rb.routine_ref).next_fire_at).toBe('2026-11-27T10:00:00.000Z');
  });

  test('hourly cap records capped and starts nothing once max_fires_per_hour is reached', async () => {
    const { svc, make, setRun, firings } = setup();
    const r = make({ triggers: [cronEvery('* * * * *')], max_fires_per_hour: 2 });
    for (let i = 1; i <= 3; i += 1) {
      const started = await svc.tick(owner, BASE + i * MIN);
      for (const ref of started) setRun(ref, 'completed'); // keep the target idle so only the cap can stop us
    }
    expect(firings(r.routine_ref).map((f) => f.decision)).toEqual(['capped', 'fired', 'fired']);
    // an hour later the window has drained
    const started = await svc.tick(owner, BASE + 62 * MIN);
    expect(started).toHaveLength(1);
  });

  test('start failure is recorded as start_failed after advancing next_fire_at, and is never retried', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    let calls = 0;
    c.startRun = async () => { calls += 1; throw new ControlPlaneApiError(503, 'runtime_unavailable', 'no runtime'); };
    await svc.tick(owner, BASE + 5 * MIN);
    await svc.tick(owner, BASE + 5 * MIN + 10_000);
    await svc.tick(owner, BASE + 5 * MIN + 20_000);
    expect(calls).toBe(1);
    const [f] = firings(r.routine_ref);
    expect(f).toMatchObject({ decision: 'start_failed' });
    expect(f!.reason).toMatch(/runtime_unavailable/);
    expect(f!.run_ref).toBeUndefined();
    expect(svc.get(owner, r.routine_ref).next_fire_at).toBe('2026-11-26T10:10:00.000Z');
    // the next slot is a new slot (not a retry)
    await svc.tick(owner, BASE + 10 * MIN);
    expect(calls).toBe(2);
  });

  test('outcomes are facts: session_ended is not success, failed/cancelled map to failed, unknown is never refired', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make({ triggers: [cronEvery('* * * * *')], max_fires_per_hour: 100 });
    const [run1] = await svc.tick(owner, BASE + MIN);
    const goalRef = c.store.runs.get(run1!)!.goal_ref;
    const goalBefore = structuredClone(c.store.goals.get(goalRef)!);

    // unknown: the run holds the target, outcome is unknown, and no new run is ever started for it
    setRun(run1!, 'unknown');
    expect(firings(r.routine_ref)[0]).toMatchObject({ decision: 'fired', outcome: 'unknown' });
    const runsBefore = c.store.runs.size;
    await svc.tick(owner, BASE + 2 * MIN);
    await svc.tick(owner, BASE + 3 * MIN);
    expect(c.store.runs.size).toBe(runsBefore);
    expect(firings(r.routine_ref).map((f) => f.decision)).toEqual(['skipped_overlap', 'skipped_overlap', 'fired']);
    expect(firings(r.routine_ref)[2]!.outcome).toBe('unknown');

    // reconciled to completed -> session_ended (facts only), goal untouched (no CompletionEvidence)
    setRun(run1!, 'completed');
    const done = firings(r.routine_ref).find((f) => f.run_ref === run1)!;
    expect(done.outcome).toBe('session_ended');
    expect(done.finished_at).toBeTruthy();
    expect(c.store.goals.get(goalRef)).toEqual(goalBefore);
    expect(JSON.stringify(c.store.goals.get(goalRef))).not.toContain('completion_evidence');

    const [run2] = await svc.tick(owner, BASE + 4 * MIN);
    setRun(run2!, 'failed');
    expect(firings(r.routine_ref).find((f) => f.run_ref === run2)!.outcome).toBe('failed');
    const [run3] = await svc.tick(owner, BASE + 5 * MIN);
    setRun(run3!, 'cancelled');
    expect(firings(r.routine_ref).find((f) => f.run_ref === run3)!.outcome).toBe('failed');
  });

  test('outcome is also reconciled by tick when an event was missed (e.g. restart)', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    const [run] = await svc.tick(owner, BASE + 5 * MIN);
    c.store.runs.get(run!)!.status = 'completed'; // no event emitted
    await svc.tick(owner, BASE + 6 * MIN);
    expect(firings(r.routine_ref)[0]!.outcome).toBe('session_ended');
  });

  test('once trigger fires once, then the routine pauses and cannot be resumed without a new schedule', async () => {
    const { svc, make, firings } = setup();
    const at = new Date(BASE + 10 * MIN).toISOString();
    const r = make({ triggers: [{ kind: 'once', at }] });
    expect(r.next_fire_at).toBe(at);
    expect(await code(() => make({ triggers: [{ kind: 'once', at: new Date(BASE - MIN).toISOString() }] }))).toBe('invalid_argument');
    const started = await svc.tick(owner, BASE + 10 * MIN + 5_000);
    expect(started).toHaveLength(1);
    expect(firings(r.routine_ref)[0]).toMatchObject({ decision: 'fired', trigger_kind: 'once', slot_key: `once:${at}` });
    const after = svc.get(owner, r.routine_ref);
    expect(after.state).toBe('paused');
    expect(after.next_fire_at).toBeUndefined();
    expect(after.revision).toBe(2);
    expect(await svc.tick(owner, BASE + 20 * MIN)).toEqual([]);
    expect(await code(() => svc.setState(owner, r.routine_ref, 'active', BASE + 21 * MIN))).toBe('routine_expired');
    // editing the schedule revives it (PATCH keeps working with If-Match)
    const patched = svc.patch(owner, r.routine_ref, { state: 'active', triggers: [cronEvery()] }, '2', BASE + 21 * MIN);
    expect(patched).toMatchObject({ state: 'active', revision: 3 });
    expect(patched.next_fire_at).toBeTruthy();
  });

  test('pausing stops ticks and resume does not replay the paused period', async () => {
    const { svc, make, firings } = setup();
    const r = make();
    svc.setState(owner, r.routine_ref, 'paused', BASE + MIN);
    expect(await svc.tick(owner, BASE + 30 * MIN)).toEqual([]);
    const resumed = svc.setState(owner, r.routine_ref, 'active', BASE + 31 * MIN);
    expect(resumed.next_fire_at).toBe('2026-11-26T10:35:00.000Z');
    expect(firings(r.routine_ref)).toEqual([]);
  });

  test('team targets dispatch through dispatchToTeam with the routine prompt', async () => {
    const { c, svc, firings } = setup();
    const lead = c.createBot(owner, { display_name: 'Lead' }, 'k-lead').bot.bot_ref;
    const team = c.createTeam(owner, { display_name: 'Squad', lead_bot_ref: lead }, 'idem-squad');
    const r = svc.create(owner, { display_name: 'Team job', prompt: 'weekly review', target: { kind: 'team', ref: team.team_ref, playbook_id: 'pb-x', staged: false }, triggers: [cronEvery()] }, BASE);
    const started = await svc.tick(owner, BASE + 5 * MIN);
    expect(started).toHaveLength(1);
    const run = c.store.runs.get(started[0]!)!;
    expect(run).toMatchObject({ team_ref: team.team_ref, bot_ref: lead, spawned_by: 'team_dispatch', playbook_id: 'pb-x' });
    expect(firings(r.routine_ref)[0]).toMatchObject({ decision: 'fired', run_ref: run.ref });
  });
});

describe('resident coexistence', () => {
  test('resident bots are projected as read-only virtual routines; mutations are 409 routine_read_only', async () => {
    const { c, svc, bot } = setup();
    const res = residentFor(c);
    res.setResident(owner, bot, { enabled: true, interval_minutes: 30, prompt: 'check things' });
    const ref = `rtn_resident_${bot}`;
    const item = svc.list(owner).items.find((i) => i.routine_ref === ref)!;
    expect(item).toMatchObject({ source: 'resident', state: 'active', prompt: 'check things', target: { kind: 'bot', ref: bot }, overlap: 'skip' });
    expect(item.triggers).toEqual([{ kind: 'cron', expr: '*/30 * * * *', timezone: 'UTC' }]);
    expect(item.next_fire_at).toBeTruthy();
    expect(svc.get(owner, ref).source).toBe('resident');
    // an interval that does not divide the hour is not faked as cron
    res.setResident(owner, bot, { interval_minutes: 45 });
    expect(svc.get(owner, ref).triggers).toEqual([]);
    for (const mutate of [
      () => svc.patch(owner, ref, { display_name: 'x' }, '1'),
      () => svc.remove(owner, ref),
      () => svc.setState(owner, ref, 'paused'),
      () => svc.setState(owner, ref, 'active'),
      () => svc.runNow(owner, ref),
    ]) expect(await code(mutate)).toBe('routine_read_only');
    // other owners cannot see it
    expect(svc.list('mallory').items).toEqual([]);
    expect(await code(() => svc.get('mallory', ref))).toBe('not_found');
    // the bot's resident config was untouched by all of that
    expect(c.store.bots.get(bot)!.resident).toMatchObject({ enabled: true, interval_minutes: 45 });
  });

  test('a resident wake records a firing on the virtual routine', async () => {
    const { c, svc, bot } = setup();
    residentFor(c).setResident(owner, bot, { enabled: true, interval_minutes: 60, prompt: 'wake' });
    const runRef = await residentFor(c).runNow(owner, bot);
    const ref = `rtn_resident_${bot}`;
    const hist = svc.firings(owner, ref);
    expect(hist.total).toBe(1);
    expect(hist.items[0]).toMatchObject({ decision: 'fired', run_ref: runRef, outcome: 'running' });
    expect(svc.get(owner, ref).last_firing?.run_ref).toBe(runRef);
  });

  test('creating a routine for a resident bot requires replace_resident, which disables resident and keeps its prompt', async () => {
    const { c, svc, bot, make } = setup();
    residentFor(c).setResident(owner, bot, { enabled: true, interval_minutes: 30, prompt: 'keep me' });
    expect(await code(() => make())).toBe('resident_active');
    expect(svc.store.routines.size).toBe(0);
    const r = make({ replace_resident: true });
    expect(r.source).toBe('routine');
    expect(c.store.bots.get(bot)!.resident).toMatchObject({ enabled: false, prompt: 'keep me', interval_minutes: 30 });
    expect(svc.get(owner, `rtn_resident_${bot}`).state).toBe('paused');
    // resident tick no longer double-triggers the bot
    expect(await residentFor(c).tick(owner, BASE + 24 * 60 * MIN)).toEqual([]);
    // ...and with the resident disabled no flag is needed
    expect(make().routine_ref).not.toBe(r.routine_ref);
  });
});

describe('scheduler integration', () => {
  test('the scheduler tick starts due routines (after resident, before drainQueuedRuns)', async () => {
    const { c, svc, make } = setup();
    const r = make({}, Date.now() - 2 * 60 * MIN); // created two hours ago: its slots are due now
    const scheduler = startScheduler(c, owner, { intervalMs: 60_000, reconcileMs: 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await scheduler.stop();
    const hist = svc.firings(owner, r.routine_ref).items;
    expect(hist.length).toBeGreaterThanOrEqual(1);
    expect(hist[0]!.decision).toBe('fired');
    expect(c.store.runs.get(hist[0]!.run_ref!)?.trigger).toBe('routine');
  });
});

describe('persistence (PGlite)', () => {
  test('routines and firings survive a restart; the same slot stays deduped; migration is versioned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-routines-'));
    try {
      const db1 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c1 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await attachRoutinesDb(c1, db1.db);
      const svc1 = routinesFor(c1);
      const bot = c1.createBot(owner, { display_name: 'Persist' }, 'k-p').bot.bot_ref;
      const r = svc1.create(owner, { display_name: 'Persisted', prompt: 'p', target: { kind: 'bot', ref: bot }, triggers: [cronEvery()], overlap: 'queue', max_fires_per_hour: 7 }, BASE);
      const fired = await svc1.runNow(owner, r.routine_ref, 'slot-1', BASE + MIN);
      expect(fired.decision).toBe('fired');
      svc1.setState(owner, r.routine_ref, 'paused', BASE + 2 * MIN);
      await svc1.settle();
      await db1.close();

      const db2 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c2 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await attachRoutinesDb(c2, db2.db);
      const svc2 = routinesFor(c2);
      const got = svc2.get(owner, r.routine_ref);
      expect(got).toMatchObject({ display_name: 'Persisted', state: 'paused', overlap: 'queue', max_fires_per_hour: 7, revision: 2 });
      expect(got.next_fire_at).toBeUndefined();
      const hist = svc2.firings(owner, r.routine_ref);
      expect(hist.items).toHaveLength(1);
      expect(hist.items[0]).toMatchObject({ firing_ref: fired.firing_ref, decision: 'fired', run_ref: fired.run_ref, slot_key: 'manual:slot-1' });
      // same slot after restart: deduped, no second firing row
      expect(await svc2.runNow(owner, r.routine_ref, 'slot-1', BASE + 3 * MIN)).toMatchObject({ decision: 'deduped', firing_ref: fired.firing_ref });
      expect(svc2.store.firings.size).toBe(1);
      // delete cascades to firings in the db too
      svc2.remove(owner, r.routine_ref);
      await svc2.settle();
      const rows = (await db2.db.execute(sql`SELECT count(*)::int AS n FROM assistant_routine_firings`)) as unknown as Array<{ n: number }>;
      expect(rows[0]!.n).toBe(0);
      await db2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('migrateAssistantDb records assistant.routines.v1 and creates the routine tables idempotently', async () => {
    const db = await createPgliteAssistantDb('memory://');
    try {
      await migrateAssistantDb(db.db);
      await migrateAssistantDb(db.db);
      const v = (await db.db.execute(sql`SELECT version FROM assistant_schema_migrations WHERE version = ${ASSISTANT_ROUTINES_SCHEMA_VERSION}`)) as unknown as Array<{ version: string }>;
      expect(v).toHaveLength(1);
      for (const t of ['assistant_routines', 'assistant_routine_firings', 'assistant_staged_runs', 'assistant_budgets', 'assistant_budget_usage', 'assistant_inbox_read']) {
        const rows = (await db.db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${t}`))) as unknown as Array<{ n: number }>;
        expect(rows[0]!.n).toBe(0);
      }
      // the unique slot index is what makes firings idempotent at the database level
      await db.db.execute(sql`INSERT INTO assistant_routine_firings (firing_ref, owner_ref, routine_ref, slot_key, decision, fired_at) VALUES ('f1','o','r','s','fired', now())`);
      let dup = false;
      try { await db.db.execute(sql`INSERT INTO assistant_routine_firings (firing_ref, owner_ref, routine_ref, slot_key, decision, fired_at) VALUES ('f2','o','r','s','fired', now())`); } catch { dup = true; }
      expect(dup).toBe(true);
    } finally { await db.close(); }
  });
});
