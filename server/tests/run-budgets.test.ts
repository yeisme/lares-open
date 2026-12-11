import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, ControlPlaneApiError, FakeHermesAdapter, Store, createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { deriveRunBudgetState as contractDerive } from '../../packages/contracts/src/routines.js';
import { budgetsFor, deriveBudgetState } from '../src/routines/budgets.js';
import { inboxReadFor } from '../src/routines/inbox-extra.js';
import { residentFor } from '../src/resident/service.js';
import { stagedFor } from '../src/routines/orchestrator.js';
import { routinesFor } from '../src/routines/service.js';
import type { TeamPlaybook } from '../src/team-playbooks.js';
import type { RunBudget, RunBudgetUsage } from '../src/routines/types.js';

const owner = 'yeisme';
const savedEnv = process.env.LARES_ROUTINES_ENABLED;
afterEach(() => { if (savedEnv === undefined) delete process.env.LARES_ROUTINES_ENABLED; else process.env.LARES_ROUTINES_ENABLED = savedEnv; });

const code = async (fn: () => unknown) => {
  try { await fn(); } catch (err) { return (err as ControlPlaneApiError).code; }
  return 'no_error';
};

function setup() {
  const c = createSeededControlPlane(undefined, owner);
  const budgets = budgetsFor(c);
  const bot = c.createBot(owner, { display_name: `B-${crypto.randomUUID().slice(0, 5)}` }, `k-${crypto.randomUUID()}`).bot.bot_ref;
  const goal = c.createGoal(owner, { title: 'g', success_criteria: 'c' }, `g-${crypto.randomUUID()}`);
  /** A direct run for a bot with a chosen trigger (default: scheduled automation). */
  const startRun = (trigger = 'resident', botRef = bot) => c.startRun(owner, goal, 'lead', trigger as 'resident', `r-${crypto.randomUUID()}`, { bot_ref: botRef, brief: 'x' });
  const notices = (cat = 'budget_alert') => [...c.store.notifications.values()].filter((n) => n.category === cat);
  return { c, budgets, bot, goal, startRun, notices };
}

describe('budget CRUD and validation', () => {
  test('merge semantics, null clears, at least one limit, scope ownership', () => {
    const { budgets, bot } = setup();
    expect(() => budgets.get(owner, 'bot', bot)).toThrow(ControlPlaneApiError);
    const a = budgets.put(owner, 'bot', bot, { runs_per_day: 10 });
    expect(a.budget).toMatchObject({ schema: 'lares.run_budget.v1', scope: { kind: 'bot', ref: bot }, runs_per_day: 10, warn_ratio: 0.8, on_exceed: 'pause', revision: 1 });
    expect(a.state).toBe('ok');
    const b = budgets.put(owner, 'bot', bot, { runs_per_hour: 3 });
    expect(b.budget).toMatchObject({ runs_per_day: 10, runs_per_hour: 3, revision: 2 });
    const c2 = budgets.put(owner, 'bot', bot, { runs_per_day: null });
    expect(c2.budget.runs_per_day).toBeUndefined();
    expect(c2.budget.runs_per_hour).toBe(3);
    expect(c2.usage).toEqual({ runs_hour: 0, runs_day: 0, tokens_known_day: 0, unknown_calls_day: 0 });
    expect(() => budgets.put(owner, 'bot', bot, { runs_per_hour: null })).toThrow(/at least one/);
    for (const bad of [{ runs_per_day: 0 }, { runs_per_day: 1.5 }, { runs_per_day: '5' }, { warn_ratio: 0 }, { warn_ratio: 1.2 }]) {
      expect(() => budgets.put(owner, 'bot', bot, bad)).toThrow(ControlPlaneApiError);
    }
    expect(() => budgets.put(owner, 'planet', bot, { runs_per_day: 1 })).toThrow(/bot.*team/);
    expect(() => budgets.put(owner, 'bot', 'bot_missing', { runs_per_day: 1 })).toThrow(/not found/i);
    expect(() => budgets.put('someone-else', 'bot', bot, { runs_per_day: 1 })).toThrow(/not found/i);
    expect(budgets.remove(owner, 'bot', bot)).toEqual({ scope: { kind: 'bot', ref: bot }, deleted: true });
    expect(budgets.remove(owner, 'bot', bot)).toEqual({ scope: { kind: 'bot', ref: bot }, deleted: false });
  });

  test('disabled switch: 503 routines_disabled and no enforcement', async () => {
    const { c, budgets, bot } = setup();
    budgets.put(owner, 'bot', bot, { runs_per_day: 1 });
    process.env.LARES_ROUTINES_ENABLED = 'false';
    expect(await code(() => budgets.get(owner, 'bot', bot))).toBe('routines_disabled');
    expect(budgets.check(owner, { bot_ref: bot }).state).toBe('ok');
    expect(c.capabilities(owner).features.run_budgets_v1).toBe(false);
  });

  test('mirrored deriveRunBudgetState matches the contract for a grid of inputs', () => {
    const base: RunBudget = { schema: 'lares.run_budget.v1', scope: { kind: 'team', ref: 't' }, warn_ratio: 0.8, on_exceed: 'pause', revision: 1 };
    const limits = [undefined, 1, 4, 10];
    const used = [0, 1, 3, 4, 8, 9, 10, 25];
    let n = 0;
    for (const h of limits) for (const d of limits) for (const t of limits) for (const u of used) for (const paused of [false, true]) for (const warn of [0.5, 0.8, 1]) {
      const budget: RunBudget = { ...base, warn_ratio: warn, ...(h ? { runs_per_hour: h } : {}), ...(d ? { runs_per_day: d } : {}), ...(t ? { tokens_per_day: t } : {}), ...(paused ? { paused_at: 'x' } : {}) };
      const usage: RunBudgetUsage = { runs_hour: u, runs_day: u, tokens_known_day: u, unknown_calls_day: 7 };
      expect(deriveBudgetState(budget, usage)).toBe(contractDerive(budget as never, usage as never));
      n++;
    }
    expect(n).toBeGreaterThan(1000);
  });
});

describe('warn once, then pause', () => {
  test('warning fires once per window (notice + inbox item); 100% pauses and sets paused_at', () => {
    const { c, budgets, bot, startRun, notices } = setup();
    budgets.put(owner, 'bot', bot, { runs_per_day: 5 });
    for (let i = 0; i < 3; i++) startRun();
    expect(budgets.check(owner, { bot_ref: bot }).state).toBe('ok');
    expect(notices()).toHaveLength(0);
    startRun(); // 4/5 = 0.8
    expect(budgets.check(owner, { bot_ref: bot }).state).toBe('warning');
    expect(budgets.check(owner, { bot_ref: bot }).state).toBe('warning');
    budgets.tick(owner);
    expect(notices().filter((n) => n.severity === 'warning')).toHaveLength(1);
    const items = residentFor(c).inbox(owner, { state: 'all' }).items.filter((i) => i.kind === 'budget');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ needs_decision: false, severity: 'warning', bot_ref: bot, read: false });
    expect(items[0]!.item_id).toMatch(/^budget:bot:.+:warning:/);

    startRun(); // 5/5
    const res = budgets.check(owner, { bot_ref: bot });
    expect(res.state).toBe('paused');
    expect(budgets.get(owner, 'bot', bot).budget.paused_at).toBeTruthy();
    expect(notices().filter((n) => n.severity === 'critical')).toHaveLength(1);
    budgets.check(owner, { bot_ref: bot });
    expect(notices().filter((n) => n.severity === 'critical')).toHaveLength(1);
    const paused = residentFor(c).inbox(owner, { state: 'all' }).items.filter((i) => i.kind === 'budget');
    expect(paused).toHaveLength(1);
    expect(paused[0]).toMatchObject({ needs_decision: true, severity: 'critical' });
  });
});

describe('a paused budget blocks automation, never chat or in-flight runs', () => {
  test('routine fire/tick -> budget_paused; resident tick skipped; chat and running runs untouched; resume + raise restores', async () => {
    const { c, budgets, bot, startRun } = setup();
    const routines = routinesFor(c);
    const rt = routines.create(owner, { display_name: 'R', prompt: 'p', target: { kind: 'bot', ref: bot }, triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }], overlap: 'queue' });
    budgets.put(owner, 'bot', bot, { runs_per_day: 2 });
    const inflight = [await startRun('user'), await startRun('user')];
    const before = c.store.runs.size;

    const fired = await routines.runNow(owner, rt.routine_ref, 'k-1');
    expect(fired.decision).toBe('budget_paused');
    expect(routines.firings(owner, rt.routine_ref).items[0]).toMatchObject({ decision: 'budget_paused' });
    expect(routines.firings(owner, rt.routine_ref).items[0]!.reason).toContain('budget_paused');
    expect(c.store.runs.size).toBe(before);

    // resident wake-up is automation too
    residentFor(c).setResident(owner, bot, { enabled: true, interval_minutes: 5, prompt: 'wake' });
    expect(await residentFor(c).tick(owner)).toEqual([]);

    // direct user chat is never blocked, in-flight runs are never killed
    const chat = await startRun('user');
    expect(chat.ref).toBeTruthy();
    for (const r of inflight) expect(c.store.runs.get(r.ref)!.status).not.toBe('failed');
    expect(budgets.get(owner, 'bot', bot).state).toBe('paused');

    // resume while still over the limit: no automation starts, the next attempt re-pauses
    expect(budgets.resume(owner, 'bot', bot).budget.paused_at).toBeUndefined();
    expect(budgets.get(owner, 'bot', bot).state).toBe('paused'); // derived from usage
    expect((await routines.runNow(owner, rt.routine_ref, 'k-2')).decision).toBe('budget_paused');
    expect(budgets.get(owner, 'bot', bot).budget.paused_at).toBeTruthy();

    // raising the limit and resuming lets automation through again
    budgets.put(owner, 'bot', bot, { runs_per_day: 50 });
    budgets.resume(owner, 'bot', bot);
    for (const r of c.store.runs.values()) r.status = 'completed';
    expect(budgets.get(owner, 'bot', bot).state).toBe('ok');
    expect((await routines.runNow(owner, rt.routine_ref, 'k-3')).decision).toBe('fired');
  });

  test('dispatchToTeam: 409 budget_exceeded with recovery raise_budget; team budget counts stage/sub runs', async () => {
    const { c, budgets, bot, goal } = setup();
    const team = c.createTeam(owner, { display_name: 'T', lead_bot_ref: bot, policy: { budget_units: 50, max_concurrent_runs: 8 } }, `kt-${crypto.randomUUID()}`);
    budgets.put(owner, 'team', team.team_ref, { runs_per_day: 2 });
    await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'one' }, 'd-1');
    await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'two' }, 'd-2');
    let err: ControlPlaneApiError | undefined;
    try { await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'three' }, 'd-3'); } catch (e) { err = e as ControlPlaneApiError; }
    expect(err).toMatchObject({ status: 409, code: 'budget_exceeded', recovery: 'raise_budget' });
    expect(budgets.get(owner, 'team', team.team_ref).usage.runs_day).toBe(2);
    // a replay of an earlier dispatch is not a new run, but a new key is blocked until resumed with a higher limit
    budgets.put(owner, 'team', team.team_ref, { runs_per_day: 20 });
    budgets.resume(owner, 'team', team.team_ref);
    await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'three' }, 'd-3');
  });
});

describe('staged stage advance', () => {
  const stage = (stage_id: string, order: number, role: 'lead' | 'researcher' | 'reviewer') => ({
    stage_id, order, title: `S ${stage_id}`, role, herdr_template: 'pa-agent', worktree_mode: 'none' as const, requires_checkpoint: false, approval_tier: 1 as const, description: stage_id, handoff_outputs: [],
  });
  const LINEAR: TeamPlaybook = { schema_version: 'assistant.team_playbook.v1', playbook_id: 't-linear', name: 't', summary: 't', recommended_max_depth: 1, stages: [stage('plan', 1, 'lead'), stage('dig', 2, 'researcher')] };

  test('next stage stays pending with a reason (not failed) until the budget allows it', async () => {
    const { c, budgets, bot, goal } = setup();
    const staged = stagedFor(c);
    staged.playbookLookup = (id) => (id === 't-linear' ? LINEAR : undefined);
    const team = c.createTeam(owner, { display_name: 'ST', lead_bot_ref: bot, policy: { budget_units: 50, max_concurrent_runs: 4 } }, `kt-${crypto.randomUUID()}`);
    const out = (await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'b', playbook_id: 't-linear', staged: true }, 'sd-1')) as { run: { ref: string }; staged_run_ref: string };
    c.store.runs.get(out.run.ref)!.status = 'completed';
    budgets.put(owner, 'team', team.team_ref, { runs_per_day: 1 }); // the lead run already used it
    await staged.sweep(owner);
    const snap = staged.get(owner, out.staged_run_ref);
    expect(snap.stages.map((s) => s.state)).toEqual(['ended', 'pending']);
    expect(snap.stages[1]!.reason).toContain('budget_paused');
    expect(snap.state).toBe('running');
    const runs = c.store.runs.size;
    await staged.sweep(owner);
    expect(c.store.runs.size).toBe(runs);

    budgets.put(owner, 'team', team.team_ref, { runs_per_day: 10 });
    budgets.resume(owner, 'team', team.team_ref);
    await staged.sweep(owner);
    const after = staged.get(owner, out.staged_run_ref);
    expect(after.stages[1]!.state).toBe('running');
    expect(after.stages[1]!.reason ?? '').not.toContain('budget_paused');
  });
});

describe('token accounting never treats unknown as zero', () => {
  test('entries without token data count as unknown_calls; only known tokens count toward the limit', async () => {
    const { c, budgets, bot } = setup();
    const run = await c.startRun(owner, c.createGoal(owner, { title: 'u', success_criteria: 'c' }, `g-${crypto.randomUUID()}`), 'lead', 'user', `r-${crypto.randomUUID()}`, { bot_ref: bot, brief: 'x' });
    budgets.put(owner, 'bot', bot, { tokens_per_day: 1000 });
    c.usage.recordUsage(owner, { run_ref: run.ref, bot_ref: bot, runtime_kind: 'pa_native' });
    c.usage.recordUsage(owner, { run_ref: run.ref, runtime_kind: 'pa_native' }); // attributed through the run
    let s = budgets.get(owner, 'bot', bot);
    const unknown0 = s.usage.unknown_calls_day - 2; // startRun itself records one usage entry without token data
    expect(unknown0).toBeGreaterThanOrEqual(0);
    expect(s.usage.tokens_known_day).toBe(0);
    expect(s.state).toBe('ok'); // unknown never pauses by itself
    c.usage.recordUsage(owner, { run_ref: run.ref, bot_ref: bot, runtime_kind: 'pa_native', input_tokens: 700, output_tokens: 100 });
    s = budgets.get(owner, 'bot', bot);
    expect(s.usage).toMatchObject({ tokens_known_day: 800, unknown_calls_day: unknown0 + 2 });
    expect(s.state).toBe('warning');
    c.usage.recordUsage(owner, { run_ref: run.ref, bot_ref: bot, runtime_kind: 'pa_native', input_tokens: 200 });
    expect(budgets.check(owner, { bot_ref: bot }).state).toBe('paused');
  });
});

describe('windows', () => {
  test('a new UTC day resets usage and warnings but paused_at stays until resume', async () => {
    const { c, budgets, bot, startRun, notices } = setup();
    budgets.put(owner, 'bot', bot, { runs_per_day: 2 });
    startRun(); startRun();
    const now = Date.now();
    expect(budgets.check(owner, { bot_ref: bot }, now).state).toBe('paused');
    const tomorrow = now + 25 * 3_600_000;
    const rolled = budgets.get(owner, 'bot', bot, tomorrow);
    expect(rolled.usage.runs_day).toBe(0);
    expect(rolled.state).toBe('paused'); // sticky until an explicit resume
    budgets.resume(owner, 'bot', bot, tomorrow);
    expect(budgets.get(owner, 'bot', bot, tomorrow).state).toBe('ok');
    expect(c.store.runs.size).toBeGreaterThan(0);
    expect(notices().length).toBeGreaterThan(0);
  });

  test('rolled usage rows keep known usage from going backwards when live data is gone', () => {
    const { c, budgets, bot, startRun } = setup();
    budgets.put(owner, 'bot', bot, { runs_per_day: 10 });
    startRun(); startRun(); startRun();
    budgets.tick(owner);
    for (const ref of [...c.store.runs.keys()]) c.store.runs.delete(ref);
    expect(budgets.get(owner, 'bot', bot).usage.runs_day).toBe(3);
  });
});

describe('inbox read state for the budget kind', () => {
  test('a warning item can be marked read (persisted read store); a paused one cannot', async () => {
    const { c, budgets, bot, startRun } = setup();
    budgets.put(owner, 'bot', bot, { runs_per_day: 5 });
    for (let i = 0; i < 4; i++) startRun();
    budgets.check(owner, { bot_ref: bot });
    const warn = residentFor(c).inbox(owner, { state: 'all' }).items.find((i) => i.kind === 'budget')!;
    const res = await residentFor(c).markInbox(owner, { item_ids: [warn.item_id] });
    expect(res.marked).toEqual([warn.item_id]);
    expect(inboxReadFor(c).isRead(owner, warn.item_id)).toBe(true);
    expect(residentFor(c).inbox(owner, { state: 'unread' }).items.filter((i) => i.kind === 'budget')).toHaveLength(0);
    startRun();
    budgets.check(owner, { bot_ref: bot });
    const paused = residentFor(c).inbox(owner, { state: 'all' }).items.find((i) => i.kind === 'budget')!;
    expect((await residentFor(c).markInbox(owner, { item_ids: [paused.item_id] })).skipped).toEqual([{ item_id: paused.item_id, reason: 'needs_decision' }]);
  });
});

describe('HTTP', () => {
  test('GET 404 -> PUT -> GET -> resume -> DELETE; capability flag', async () => {
    const { c, bot, startRun } = setup();
    const srv = createServer(c, 0, '127.0.0.1');
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-ref': owner }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      const miss = await call('GET', `/v1/budgets/bot/${bot}`);
      expect(miss.status).toBe(404);
      const put = await call('PUT', `/v1/budgets/bot/${bot}`, { runs_per_day: 2, warn_ratio: 0.5 });
      expect(put.status).toBe(200);
      expect(await put.json()).toMatchObject({ budget: { scope: { kind: 'bot', ref: bot }, runs_per_day: 2, warn_ratio: 0.5, revision: 1 }, usage: { runs_day: 0 }, state: 'ok' });
      expect((await call('PUT', `/v1/budgets/bot/${bot}`, { runs_per_day: 0 })).status).toBe(400);
      startRun(); startRun();
      const got = (await (await call('GET', `/v1/budgets/bot/${bot}`)).json()) as { state: string };
      expect(got.state).toBe('paused');
      const resumed = await call('POST', `/v1/budgets/bot/${bot}/resume`, {});
      expect(resumed.status).toBe(200);
      expect((await call('PATCH', `/v1/budgets/bot/${bot}`, {})).status).toBe(405);
      expect(await (await call('DELETE', `/v1/budgets/bot/${bot}`)).json()).toEqual({ scope: { kind: 'bot', ref: bot }, deleted: true });
      expect((await call('GET', `/v1/budgets/bot/${bot}`)).status).toBe(404);
      expect(c.capabilities(owner).features.run_budgets_v1).toBe(true);
    } finally { srv.stop(true); }
  });
});

describe('persistence (PGlite)', () => {
  test('budget, paused_at and rolled usage survive a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-budget-'));
    try {
      const db1 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c1 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await budgetsFor(c1).attachDb(db1.db);
      await inboxReadFor(c1).attach(db1.db);
      const bot = c1.createBot(owner, { display_name: 'P' }, 'k-p').bot.bot_ref;
      const goal = c1.createGoal(owner, { title: 'g', success_criteria: 'c' }, 'g-p');
      budgetsFor(c1).put(owner, 'bot', bot, { runs_per_day: 2, tokens_per_day: 500 });
      await c1.startRun(owner, goal, 'lead', 'resident', 'r-1', { bot_ref: bot, brief: 'x' });
      await c1.startRun(owner, goal, 'lead', 'resident', 'r-2', { bot_ref: bot, brief: 'x' });
      expect(budgetsFor(c1).check(owner, { bot_ref: bot }).state).toBe('paused');
      budgetsFor(c1).tick(owner);
      inboxReadFor(c1).set(owner, 'budget:bot:x:warning:y', true);
      await budgetsFor(c1).settle();
      await inboxReadFor(c1).settle();
      const before = budgetsFor(c1).store.get(owner, { kind: 'bot', ref: bot })!;
      await db1.close();

      const db2 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c2 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await budgetsFor(c2).attachDb(db2.db);
      await inboxReadFor(c2).attach(db2.db);
      const after = budgetsFor(c2).store.get(owner, { kind: 'bot', ref: bot })!;
      expect(after).toMatchObject({ runs_per_day: 2, tokens_per_day: 500, paused_at: before.paused_at, revision: before.revision });
      expect(inboxReadFor(c2).isRead(owner, 'budget:bot:x:warning:y')).toBe(true);
      expect(budgetsFor(c2).statusOf(after).usage.runs_day).toBe(2); // rolled row survives; live runs are gone
      expect(budgetsFor(c2).statusOf(after).state).toBe('paused');
      await db2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
