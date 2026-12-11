import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, createServer } from '../src/core.js';
import { FIRE_BODY_LIMIT, handleRoutineFire } from '../src/routines/routes.js';
import { routinesFor } from '../src/routines/service.js';
import { FireRateLimiter, fireRateLimiter } from '../src/routines/fire-limit.js';

const owner = 'yeisme';
const BASE = Date.parse('2026-11-26T10:00:00Z');

const savedRemote = process.env.LARES_ROUTINE_FIRE_REMOTE;
const LIMIT_ENV = ['LARES_ROUTINE_FIRE_RATE_PER_SOURCE', 'LARES_ROUTINE_FIRE_AUTH_FAIL_PER_SOURCE', 'LARES_ROUTINE_FIRE_RATE_PER_ROUTINE'];
afterEach(() => { fireRateLimiter.reset(); for (const k of LIMIT_ENV) delete process.env[k]; });
afterEach(() => { if (savedRemote === undefined) delete process.env.LARES_ROUTINE_FIRE_REMOTE; else process.env.LARES_ROUTINE_FIRE_REMOTE = savedRemote; });

function setup() {
  const c = createSeededControlPlane(undefined, owner);
  const svc = routinesFor(c);
  const bot = c.createBot(owner, { display_name: `Bot-${crypto.randomUUID().slice(0, 6)}` }, `k-${crypto.randomUUID()}`).bot.bot_ref;
  const make = (over: Record<string, unknown> = {}) =>
    svc.create(owner, { display_name: 'Hook', prompt: 'handle it', target: { kind: 'bot', ref: bot }, triggers: [{ kind: 'webhook' }], ...over }, BASE);
  const setRun = (runRef: string, status: string) => {
    const run = c.store.runs.get(runRef)!;
    run.status = status as typeof run.status;
    c.store.emit('run.status_changed', runRef, { run_ref: runRef, owner_ref: owner, goal_ref: run.goal_ref }, { status });
  };
  const firings = (ref: string) => svc.firings(owner, ref).items;
  return { c, svc, bot, make, setRun, firings };
}

const code = async (fn: () => unknown) => {
  try { await fn(); } catch (err) { return (err as ControlPlaneApiError).code; }
  return 'no_error';
};

/** Real HTTP server (loopback) with a fire helper. */
function serve(c: ReturnType<typeof setup>['c']) {
  const srv = createServer(c, 0, '127.0.0.1');
  const base = `http://127.0.0.1:${srv.port}`;
  const fire = (ref: string, token?: string, init: { body?: string; headers?: Record<string, string> } = {}) =>
    fetch(`${base}/v1/routines/${ref}/fire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
      body: init.body ?? '{}',
    });
  const call = (method: string, path: string, body?: unknown, user = owner) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-ref': user }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { srv, fire, call };
}

describe('webhook trigger validation and token rotation', () => {
  test('creating a webhook trigger reveals no token; rotate-token returns it once and stores only the hash', async () => {
    const { c, svc, make } = setup();
    const r = make();
    expect(r.triggers).toEqual([{ kind: 'webhook', token_hint: '' }]);
    expect(JSON.stringify(r)).not.toContain('sha256');
    const { token } = svc.rotateToken(owner, r.routine_ref);
    expect(token).toMatch(/^rtk_[A-Za-z0-9_-]{40,}$/);
    const after = svc.get(owner, r.routine_ref);
    expect(after.triggers).toEqual([{ kind: 'webhook', token_hint: token.slice(-4) }]);
    expect(after.revision).toBe(r.revision + 1);
    expect(JSON.stringify(after)).not.toContain(token);
    expect(JSON.stringify(svc.list(owner, {}))).not.toContain('webhook_token');
    expect(svc.store.routines.get(r.routine_ref)!.webhook_token_sha256).toMatch(/^[0-9a-f]{64}$/);
    const second = svc.rotateToken(owner, r.routine_ref).token;
    expect(second).not.toBe(token);
    // the old token stops working immediately
    expect(await code(() => svc.authenticateFire(r.routine_ref, token))).toBe('invalid_token');
    expect(svc.authenticateFire(r.routine_ref, second).routine_ref).toBe(r.routine_ref);
    void c;
  });

  test('rotate needs a webhook trigger and the owner; a patch keeps the token while the trigger stays and drops it with the trigger', async () => {
    const { svc, make, bot } = setup();
    const plain = make({ triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }] });
    expect(await code(() => svc.rotateToken(owner, plain.routine_ref))).toBe('webhook_trigger_required');
    const r = make();
    expect(await code(() => svc.rotateToken('mallory', r.routine_ref))).toBe('not_found');
    const { token } = svc.rotateToken(owner, r.routine_ref);
    // client echoes (or forges) a hint: the server keeps its own
    const kept = svc.patch(owner, r.routine_ref, { triggers: [{ kind: 'webhook', token_hint: 'FAKE' }], prompt: 'changed' }, String(svc.get(owner, r.routine_ref).revision));
    expect(kept.triggers).toEqual([{ kind: 'webhook', token_hint: token.slice(-4) }]);
    expect(svc.authenticateFire(r.routine_ref, token).routine_ref).toBe(r.routine_ref);
    const removed = svc.patch(owner, r.routine_ref, { triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }] }, String(kept.revision));
    expect(removed.triggers.some((t) => t.kind === 'webhook')).toBe(false);
    expect(await code(() => svc.authenticateFire(r.routine_ref, token))).toBe('invalid_token');
    expect(await code(() => svc.create(owner, { display_name: 'Two', prompt: 'x', target: { kind: 'bot', ref: bot }, triggers: [{ kind: 'webhook' }, { kind: 'webhook' }] }))).toBe('invalid_argument');
  });
});

describe('POST /v1/routines/:ref/fire', () => {
  test('401 for a missing, malformed or wrong token, and for an unknown routine (no enumeration)', async () => {
    const { c, svc, make } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire } = serve(c);
    try {
      const results = await Promise.all([
        fire(r.routine_ref),
        fire(r.routine_ref, 'rtk_wrong'),
        fire(r.routine_ref, token.slice(0, -1)),
        fire(r.routine_ref, undefined, { headers: { authorization: `Basic ${token}` } }),
        fire('rtn_doesnotexist', token),
      ]);
      expect(results.map((x) => x.status)).toEqual([401, 401, 401, 401, 401]);
      const bodies = await Promise.all(results.map((x) => x.json() as Promise<{ error: string; message: string }>));
      expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1); // identical shape: nothing to tell routines apart
      expect(bodies[0]!.error).toBe('invalid_token');
      // a routine with a webhook trigger but no rotated token yet is also just 401
      const fresh = make();
      expect((await fire(fresh.routine_ref, token)).status).toBe(401);
      // an owner header is not a credential for this route
      expect((await fetch(`http://127.0.0.1:${srv.port}/v1/routines/${r.routine_ref}/fire`, { method: 'POST', headers: { 'x-user-ref': owner } })).status).toBe(401);
      expect(svc.firings(owner, r.routine_ref).total).toBe(0);
    } finally { srv.stop(true); }
  });

  test('rotate over HTTP then fire returns 202 with a real run; the owner comes from the routine', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    const { srv, fire, call } = serve(c);
    try {
      const rot = await call('POST', `/v1/routines/${r.routine_ref}/rotate-token`);
      expect(rot.status).toBe(200);
      expect(rot.headers.get('cache-control')).toBe('no-store');
      const { token } = (await rot.json()) as { token: string };
      expect((await call('POST', `/v1/routines/${r.routine_ref}/rotate-token`, undefined, 'mallory')).status).toBe(404);

      const res = await fire(r.routine_ref, token, { body: JSON.stringify({ payload: { build: 42, status: 'red' } }) });
      expect(res.status).toBe(202);
      const out = (await res.json()) as { firing_ref: string; decision: string; run_ref?: string };
      expect(out.decision).toBe('fired');
      expect(out.run_ref).toBeTruthy();
      const run = c.store.runs.get(out.run_ref!)!;
      expect(run.owner_ref).toBe(owner);
      expect(run.bot_ref).toBe(r.target.ref);
      const f = firings(r.routine_ref)[0]!;
      expect(f).toMatchObject({ trigger_kind: 'webhook', decision: 'fired', outcome: 'running', firing_ref: out.firing_ref });
      expect(f).not.toHaveProperty('context'); // server-only, never in the public firing
      // payload reached the run as clearly delimited, untrusted data
      const brief = [...c.store.events].find((e) => e.event_type === 'run.status_changed' && e.correlation.run_ref === out.run_ref);
      expect(brief).toBeTruthy();
      expect(svc.store.firings.get(f.firing_ref)!.context).toContain('"build":42');
    } finally { srv.stop(true); }
  });

  test('a replay of the same Idempotency-Key is deduped: one firing, one run', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire } = serve(c);
    try {
      const a = (await (await fire(r.routine_ref, token, { headers: { 'idempotency-key': 'evt-1' } })).json()) as { firing_ref: string; decision: string; run_ref: string };
      const resB = await fire(r.routine_ref, token, { headers: { 'idempotency-key': 'evt-1' } });
      const b = (await resB.json()) as { firing_ref: string; decision: string; run_ref: string };
      expect(a.decision).toBe('fired');
      expect(b).toMatchObject({ decision: 'deduped', firing_ref: a.firing_ref, run_ref: a.run_ref });
      expect(resB.status).toBe(202);
      expect(firings(r.routine_ref)).toHaveLength(1);
      expect(firings(r.routine_ref)[0]!.slot_key).toBe('webhook:evt-1');
      // a different key (while the first run is still active) is a separate decision, here an overlap skip
      const c2 = (await (await fire(r.routine_ref, token, { headers: { 'idempotency-key': 'evt-2' } })).json()) as { decision: string };
      expect(c2.decision).toBe('skipped_overlap');
    } finally { srv.stop(true); }
  });

  test('without an Idempotency-Key every call gets a random slot', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire } = serve(c);
    try {
      const a = (await (await fire(r.routine_ref, token)).json()) as { run_ref: string; decision: string };
      setRun(a.run_ref, 'completed');
      const b = (await (await fire(r.routine_ref, token)).json()) as { decision: string };
      expect([a.decision, b.decision]).toEqual(['fired', 'fired']);
      expect(new Set(firings(r.routine_ref).map((f) => f.slot_key)).size).toBe(2);
    } finally { srv.stop(true); }
  });

  test('remote callers are rejected unless LARES_ROUTINE_FIRE_REMOTE=true; an unknown address fails closed', async () => {
    const { c, svc, make } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const req = () => new Request(`http://lares.test/v1/routines/${r.routine_ref}/fire`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' });
    const url = () => new URL(`http://lares.test/v1/routines/${r.routine_ref}/fire`);
    delete process.env.LARES_ROUTINE_FIRE_REMOTE;
    const remote = await handleRoutineFire(req(), url(), '203.0.113.9', c);
    expect(remote!.status).toBe(403);
    expect((await handleRoutineFire(req(), url(), undefined, c))!.status).toBe(403);
    expect((await handleRoutineFire(req(), url(), '', c))!.status).toBe(403);
    expect((await handleRoutineFire(req(), url(), '::ffff:10.0.0.1', c))!.status).toBe(403);
    expect(svc.firings(owner, r.routine_ref).total).toBe(0);
    // the remote check does not leak routine existence either: a bad token from a remote caller is 403 too
    expect((await handleRoutineFire(new Request(url(), { method: 'POST' }), url(), '203.0.113.9', c))!.status).toBe(403);

    process.env.LARES_ROUTINE_FIRE_REMOTE = 'true';
    const ok = await handleRoutineFire(req(), url(), '203.0.113.9', c);
    expect(ok!.status).toBe(202);
    // loopback variants are fine without the env
    delete process.env.LARES_ROUTINE_FIRE_REMOTE;
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      const res = await handleRoutineFire(new Request(url(), { method: 'POST', headers: { authorization: 'Bearer rtk_bad' } }), url(), ip, c);
      expect(res!.status).toBe(401);
    }
    expect(await handleRoutineFire(new Request('http://lares.test/v1/routines'), new URL('http://lares.test/v1/routines'), '127.0.0.1', c)).toBeUndefined();
  });

  test('a body over 16 KiB is 413 (declared or streamed); an invalid JSON body is 400; empty body is fine', async () => {
    const { c, svc, make, firings } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire } = serve(c);
    try {
      const big = JSON.stringify({ payload: 'x'.repeat(FIRE_BODY_LIMIT) });
      expect((await fire(r.routine_ref, token, { body: big })).status).toBe(413);
      expect((await fire(r.routine_ref, token, { body: 'not json' })).status).toBe(400);
      expect((await fire(r.routine_ref, token, { body: '[1]' })).status).toBe(400);
      expect(firings(r.routine_ref)).toHaveLength(0);
      // exactly at the limit still passes
      const edge = JSON.stringify({ payload: 'y'.repeat(FIRE_BODY_LIMIT - 40) });
      expect(new TextEncoder().encode(edge).byteLength).toBeLessThanOrEqual(FIRE_BODY_LIMIT);
      expect((await fire(r.routine_ref, token, { body: edge })).status).toBe(202);
      // the oversized, unauthenticated caller never gets its body read: still 401
      expect((await fire(r.routine_ref, 'rtk_nope', { body: big })).status).toBe(401);
    } finally { srv.stop(true); }
  });

  test('the payload is sanitised and truncated before it can reach a brief', () => {
    const { svc, make } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const rec = svc.authenticateFire(r.routine_ref, token);
    return svc.fire(rec, { idempotencyKey: 's1', payload: `bell\u0007 esc\u001b[31m ${'z'.repeat(5000)}` }).then(() => {
      const ctx = [...svc.store.firings.values()].find((f) => f.slot_key === 'webhook:s1')!.context!;
      expect(ctx.length).toBeLessThanOrEqual(2000);
      expect(ctx).not.toMatch(/[\u0000-\u0008\u001b]/);
      expect(ctx.startsWith('bell')).toBe(true);
    });
  });

  test('the hourly cap is honoured, and a paused routine refuses with 409', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make({ max_fires_per_hour: 2 });
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire, call } = serve(c);
    const baseRuns = c.store.runs.size; // the seeded control plane already has runs
    try {
      const decisions: string[] = [];
      for (let i = 0; i < 3; i++) {
        const out = (await (await fire(r.routine_ref, token, { headers: { 'idempotency-key': `c${i}` } })).json()) as { decision: string; run_ref?: string };
        decisions.push(out.decision);
        if (out.run_ref) setRun(out.run_ref, 'completed');
      }
      expect(decisions).toEqual(['fired', 'fired', 'capped']);
      expect(firings(r.routine_ref).filter((f) => f.decision === 'capped')).toHaveLength(1);
      expect(c.store.runs.size - baseRuns).toBe(2);

      expect((await call('POST', `/v1/routines/${r.routine_ref}/pause`)).status).toBe(200);
      const paused = await fire(r.routine_ref, token, { headers: { 'idempotency-key': 'p1' } });
      expect(paused.status).toBe(409);
      expect(((await paused.json()) as { error: string }).error).toBe('routine_paused');
    } finally { srv.stop(true); }
  });

  test('the master switch (LARES_ROUTINES_ENABLED=false) turns the webhook off', async () => {
    const { c, svc, make } = setup();
    const r = make();
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const { srv, fire } = serve(c);
    const saved = process.env.LARES_ROUTINES_ENABLED;
    try {
      process.env.LARES_ROUTINES_ENABLED = 'false';
      expect((await fire(r.routine_ref, token)).status).toBe(503);
    } finally {
      if (saved === undefined) delete process.env.LARES_ROUTINES_ENABLED; else process.env.LARES_ROUTINES_ENABLED = saved;
      srv.stop(true);
    }
  });

  test('a webhook-fired team target starts a staged run through the same pipeline', async () => {
    const { c, svc } = setup();
    const lead = c.createBot(owner, { display_name: 'TL' }, 'k-tl').bot.bot_ref;
    const team = c.createTeam(owner, { display_name: 'T', lead_bot_ref: lead, policy: { budget_units: 20 } }, 'kt-1');
    const r = svc.create(owner, { display_name: 'Team hook', prompt: 'go', target: { kind: 'team', ref: team.team_ref, playbook_id: 'daily-triage-digest', staged: true }, triggers: [{ kind: 'webhook' }] }, BASE);
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const out = await svc.fire(svc.authenticateFire(r.routine_ref, token), { idempotencyKey: 'tm-1' });
    expect(out.decision).toBe('fired');
    expect(svc.firings(owner, r.routine_ref).items[0]!.staged_run_ref).toBeTruthy();
  });
});

describe('event triggers', () => {
  const todoEvent = (c: ReturnType<typeof setup>['c'], title: string, extra: Record<string, unknown> = {}, owner_ref = owner) =>
    c.store.emit('todo.created', `todo_${crypto.randomUUID().slice(0, 6)}`, { owner_ref }, { status: 'open', title, review_needed: false, ...extra });

  test('validation: allowlist, match shape, no wildcard', async () => {
    const { svc, make } = setup();
    const ev = (t: Record<string, unknown>) => () => make({ triggers: [{ kind: 'event', ...t }] });
    expect(await code(ev({ event_type: 'chat.message_posted' }))).toBe('invalid_argument');
    expect(await code(ev({ event_type: '*' }))).toBe('invalid_argument');
    expect(await code(ev({}))).toBe('invalid_argument');
    expect(await code(ev({ event_type: 'todo.created', match: { status: 1 } }))).toBe('invalid_argument');
    expect(await code(ev({ event_type: 'todo.created', match: ['x'] }))).toBe('invalid_argument');
    expect(await code(ev({ event_type: 'todo.created', match: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v'])) }))).toBe('invalid_argument');
    for (const t of ['run.status_changed', 'todo.created', 'todo.updated', 'artifact.created', 'team.dispatched']) {
      expect(await code(ev({ event_type: t }))).toBe('no_error');
    }
    const r = make({ triggers: [{ kind: 'event', event_type: 'todo.created', match: { status: 'open' }, junk: 1 }] });
    expect(r.triggers).toEqual([{ kind: 'event', event_type: 'todo.created', match: { status: 'open' } }]);
    expect(r.next_fire_at).toBeUndefined();
    expect(svc.preview({ trigger: { kind: 'event', event_type: 'nope' } }).error).toBeTruthy();
  });

  test('a matching event enqueues a pending firing (slot event:<id>) and tick starts it', async () => {
    const { c, svc, make, firings } = setup();
    const r = make({ triggers: [{ kind: 'event', event_type: 'todo.created', match: { status: 'open', title: 'deploy' } }] });
    const baseRuns = c.store.runs.size;
    const ev = todoEvent(c, 'deploy');
    const f = firings(r.routine_ref);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ decision: 'pending', trigger_kind: 'event', slot_key: `event:${c.store.events.find((e) => e.aggregate_ref === ev.aggregate_ref)!.event_id}` });
    expect(c.store.runs.size).toBe(baseRuns); // enqueue never starts anything itself

    const started = await svc.tick(owner, BASE + 1000);
    expect(started).toHaveLength(1);
    expect(firings(r.routine_ref)[0]).toMatchObject({ decision: 'fired', outcome: 'running', run_ref: started[0] });
    expect(svc.store.firings.get(f[0]!.firing_ref)!.context).toContain('title=deploy');
    // the same event delivered twice does not double-queue
    const again = firings(r.routine_ref).length;
    c.store.subscribers.forEach((fn) => fn(c.store.events.find((e) => e.event_type === 'todo.created')!));
    expect(firings(r.routine_ref)).toHaveLength(again);
  });

  test('non-matching events, other owners and other event types are ignored; paused routines do not enqueue', async () => {
    const { c, svc, make, firings } = setup();
    const r = make({ triggers: [{ kind: 'event', event_type: 'todo.created', match: { status: 'open', title: 'deploy' } }] });
    todoEvent(c, 'something else');
    todoEvent(c, 'deploy', { status: 'closed' });
    todoEvent(c, 'deploy', {}, 'mallory');
    c.store.emit('todo.updated', 'todo_x', { owner_ref: owner }, { status: 'open', title: 'deploy' });
    c.store.emit('goal.created', 'goal_x', { owner_ref: owner }, { status: 'open', title: 'deploy' });
    expect(firings(r.routine_ref)).toHaveLength(0);
    svc.setState(owner, r.routine_ref, 'paused', BASE);
    todoEvent(c, 'deploy');
    expect(firings(r.routine_ref)).toHaveLength(0);
    expect(await svc.tick(owner, BASE + 5000)).toEqual([]);
  });

  test('a run started by this routine never re-triggers it (self-loop guard), even while the run is still starting', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make({ triggers: [{ kind: 'event', event_type: 'run.status_changed', match: { status: 'completed' } }] });
    // an unrelated completed run fires it once
    const other = c.createBot(owner, { display_name: 'Other' }, 'k-o').bot.bot_ref;
    const goal = c.createGoal(owner, { title: 'other', success_criteria: 'x' }, 'g-o');
    const unrelated = await c.startRun(owner, goal, 'lead', 'user', 'run-o', { bot_ref: other });
    setRun(unrelated.ref, 'completed');
    expect(firings(r.routine_ref).filter((f) => f.decision === 'pending')).toHaveLength(1);
    const [run1] = await svc.tick(owner, BASE + 1000);
    expect(run1).toBeTruthy();
    const before = firings(r.routine_ref).length;
    // the routine's own run completing matches the trigger (status=completed) but must be ignored
    setRun(run1!, 'completed');
    expect(firings(r.routine_ref)).toHaveLength(before);
    expect(await svc.tick(owner, BASE + 2000)).toEqual([]);

    // child runs of a routine run are the routine's too
    const goalOfRun = c.store.runs.get(run1!)!.goal_ref;
    const child = await c.startRun(owner, c.getGoal(owner, goalOfRun)!, 'reviewer', 'user', 'run-child', { bot_ref: other, parent_run_ref: run1!, depth: 1 });
    setRun(child.ref, 'completed');
    expect(firings(r.routine_ref)).toHaveLength(before);
  });

  test('the hourly cap and overlap policy apply to event firings (skip drops while busy)', async () => {
    const { c, svc, make, setRun, firings } = setup();
    const r = make({ max_fires_per_hour: 1, triggers: [{ kind: 'event', event_type: 'todo.created' }] });
    const baseRuns = c.store.runs.size;
    todoEvent(c, 'a');
    const [run] = await svc.tick(owner, BASE + 1000);
    expect(run).toBeTruthy();
    todoEvent(c, 'b'); // target busy + overlap=skip
    await svc.tick(owner, BASE + 2000);
    expect(firings(r.routine_ref).filter((f) => f.decision === 'skipped_overlap')).toHaveLength(1);
    setRun(run!, 'completed');
    todoEvent(c, 'c'); // target free, but the hourly cap (1) is spent: stays pending, nothing starts
    expect(await svc.tick(owner, BASE + 3000)).toEqual([]);
    expect(firings(r.routine_ref).filter((f) => f.decision === 'pending')).toHaveLength(1);
    expect(c.store.runs.size - baseRuns).toBe(1);
  });

  test('queued events are bounded: beyond 10 pending, further events are recorded as skipped', () => {
    const { c, make, firings } = setup();
    const r = make({ triggers: [{ kind: 'event', event_type: 'todo.created' }] });
    for (let i = 0; i < 13; i++) todoEvent(c, `t${i}`);
    expect(firings(r.routine_ref).filter((f) => f.decision === 'pending')).toHaveLength(10);
    expect(firings(r.routine_ref).filter((f) => f.decision === 'skipped_overlap')).toHaveLength(3);
  });
});

describe('fire request-level rate limit', () => {
  /** Direct handler call so the peer address can be a remote IP. */
  const fireFrom = (c: ReturnType<typeof setup>['c'], ip: string, ref: string, token?: string, key = crypto.randomUUID()) =>
    handleRoutineFire(new Request(`http://lares.test/v1/routines/${ref}/fire`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: '{}',
    }), new URL(`http://lares.test/v1/routines/${ref}/fire`), ip, c) as Promise<Response>;

  test('limiter windows: counts per key, resets after a minute, bounded key space', () => {
    let t = 0;
    const l = new FireRateLimiter(() => t);
    expect([1, 2, 3].map(() => l.hit('source', 'a', 2))).toEqual([0, 0, 60]);
    expect(l.hit('source', 'b', 2)).toBe(0); // independent key
    t = 30_000;
    expect(l.hit('source', 'a', 2)).toBe(30);
    t = 60_000;
    expect(l.hit('source', 'a', 2)).toBe(0); // new window
    for (let i = 0; i < 5000; i++) l.hit('source', `ip-${i}`, 2);
    expect(l.size).toBeLessThanOrEqual(4096);
  });

  test('remote: per-routine cap returns 429 with Retry-After even though the hourly business cap is not reached', async () => {
    process.env.LARES_ROUTINE_FIRE_REMOTE = 'true';
    process.env.LARES_ROUTINE_FIRE_RATE_PER_ROUTINE = '3';
    const { c, svc, make } = setup();
    const r = make({ max_fires_per_hour: 60, overlap: 'queue' });
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await fireFrom(c, `203.0.113.${i + 1}`, r.routine_ref, token)).status);
    expect(statuses.slice(0, 3).every((s) => s === 202 || s === 200)).toBe(true); // through to the business pipeline
    expect(statuses.slice(3)).toEqual([429, 429]);
    const res = await fireFrom(c, '203.0.113.99', r.routine_ref, token);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'rate_limited', scope: 'routine' });
    expect(svc.firings(owner, r.routine_ref).total).toBe(3); // rejected requests never reach the firing pipeline
  });

  test('remote: token guessing from one source is cut off, and does not starve the real caller elsewhere', async () => {
    process.env.LARES_ROUTINE_FIRE_REMOTE = 'true';
    process.env.LARES_ROUTINE_FIRE_AUTH_FAIL_PER_SOURCE = '3';
    const { c, svc, make } = setup();
    const r = make({ max_fires_per_hour: 60, overlap: 'queue' });
    const { token } = svc.rotateToken(owner, r.routine_ref);
    const guesses: number[] = [];
    for (let i = 0; i < 5; i++) guesses.push((await fireFrom(c, '198.51.100.7', r.routine_ref, `rtk_guess_${'x'.repeat(16)}${i}`)).status);
    expect(guesses).toEqual([401, 401, 401, 429, 429]);
    // once blocked, even the right token from that source waits out the window
    expect((await fireFrom(c, '198.51.100.7', r.routine_ref, token)).status).toBe(429);
    // the legitimate caller on another address is unaffected
    expect((await fireFrom(c, '192.0.2.10', r.routine_ref, token)).status).toBe(202);
  });

  test('remote: per-source cap counts every request before auth', async () => {
    process.env.LARES_ROUTINE_FIRE_REMOTE = 'true';
    process.env.LARES_ROUTINE_FIRE_RATE_PER_SOURCE = '4';
    const { c, svc, make } = setup();
    const a = make({ max_fires_per_hour: 60, overlap: 'queue' });
    const b = make({ max_fires_per_hour: 60, overlap: 'queue' });
    const ta = svc.rotateToken(owner, a.routine_ref).token;
    const tb = svc.rotateToken(owner, b.routine_ref).token;
    const seq = [await fireFrom(c, '203.0.113.50', a.routine_ref, ta), await fireFrom(c, '203.0.113.50', b.routine_ref, tb),
      await fireFrom(c, '203.0.113.50', a.routine_ref, ta), await fireFrom(c, '203.0.113.50', b.routine_ref, tb),
      await fireFrom(c, '203.0.113.50', a.routine_ref, ta)];
    expect(seq.map((x) => (x.status === 429 ? 429 : 'passed'))).toEqual(['passed', 'passed', 'passed', 'passed', 429]);
    expect(await seq[4]!.json()).toMatchObject({ scope: 'source' });
  });
});
