import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, ControlPlaneApiError, FakeHermesAdapter, Store, createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import type { TeamPlaybook, TeamPlaybookStage } from '../src/team-playbooks.js';
import { stagedFor } from '../src/routines/orchestrator.js';
import { routinesFor } from '../src/routines/service.js';

const owner = 'yeisme';
const savedEnv = process.env.LARES_ROUTINES_ENABLED;
afterEach(() => { if (savedEnv === undefined) delete process.env.LARES_ROUTINES_ENABLED; else process.env.LARES_ROUTINES_ENABLED = savedEnv; });

const stage = (stage_id: string, order: number, role: TeamPlaybookStage['role'], over: Partial<TeamPlaybookStage> = {}): TeamPlaybookStage => ({
  stage_id, order, title: `Stage ${stage_id}`, role, herdr_template: 'pa-agent', worktree_mode: 'none', requires_checkpoint: false, approval_tier: 1,
  description: `do ${stage_id}`, handoff_outputs: [`${stage_id}-notes`], ...over,
});
const playbook = (playbook_id: string, stages: TeamPlaybookStage[]): TeamPlaybook => ({
  schema_version: 'assistant.team_playbook.v1', playbook_id, name: playbook_id, summary: 'test', recommended_max_depth: 1, stages,
});
/** lead -> researcher -> reviewer, all tier 1 (no gate). */
const LINEAR = playbook('t-linear', [stage('plan', 1, 'lead'), stage('dig', 2, 'researcher'), stage('check', 3, 'reviewer')]);
/** lead, then three parallel implementers (same order), then a verifier. */
const FANOUT = playbook('t-fanout', [stage('plan', 1, 'lead'), stage('a', 2, 'implementer'), stage('b', 2, 'implementer'), stage('c', 2, 'implementer'), stage('join', 3, 'verifier')]);

function setup(policy: Record<string, unknown> = {}, pbs: TeamPlaybook[] = [LINEAR, FANOUT]) {
  const c = createSeededControlPlane(undefined, owner);
  const staged = stagedFor(c);
  const base = staged.playbookLookup;
  staged.playbookLookup = (id) => pbs.find((p) => p.playbook_id === id) ?? base(id);
  const bot = (n: string) => c.createBot(owner, { display_name: `${n}-${crypto.randomUUID().slice(0, 4)}` }, `k-${crypto.randomUUID()}`).bot.bot_ref;
  const lead = bot('lead');
  const reviewer = bot('rev');
  const writer = bot('writer');
  const team = c.createTeam(owner, {
    display_name: 'Staged Team', lead_bot_ref: lead,
    members: [{ member_ref: reviewer, kind: 'bot', role: 'reviewer' }, { member_ref: writer, kind: 'bot', role: 'member' }],
    policy: { max_concurrent_runs: 4, budget_units: 100, approval_tier_ceiling: 1, ...policy },
  }, `kt-${crypto.randomUUID()}`);
  const t = c.store.agentTeams.get(team.team_ref)!;
  t.members.find((m) => m.member_ref === writer)!.capabilities = ['implementer', 'writing'];
  const goal = c.createGoal(owner, { title: 'Ship it', success_criteria: 'done' }, `g-${crypto.randomUUID()}`);
  const dispatch = (over: Record<string, unknown> = {}, key = `d-${crypto.randomUUID()}`) =>
    c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'ORIGINAL BRIEF', playbook_id: 'bug-hunt-verify', staged: true, ...over }, key);
  /** Move a run to a status and emit the same event the control plane does, then let the orchestrator settle. */
  const setRun = async (runRef: string, status: string) => {
    const run = c.store.runs.get(runRef)!;
    run.status = status as typeof run.status;
    c.store.emit('run.status_changed', runRef, { run_ref: runRef, owner_ref: owner }, { status });
    await staged.idle();
  };
  const get = (ref: string) => staged.get(owner, ref);
  return { c, staged, team: t, goal, lead, reviewer, writer, dispatch, setRun, get };
}

const code = async (fn: () => unknown) => {
  try { await fn(); } catch (err) { return (err as ControlPlaneApiError).code; }
  return 'no_error';
};
const states = (r: { stages: { state: string }[] }) => r.stages.map((s) => s.state).join(',');

describe('dispatchToTeam staged flag', () => {
  test('default is unchanged: lead-only, no staged run, no extra response field', async () => {
    const { c, team, goal, staged } = setup();
    const out = await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, brief: 'plain', playbook_id: 'bug-hunt-verify' }, 'plain-1');
    expect('staged_run_ref' in out).toBe(false);
    expect(out.run.playbook_id).toBe('bug-hunt-verify');
    expect(staged.list(owner, team.team_ref).total).toBe(0);
    await staged.sweep(owner);
    expect([...c.store.runs.values()].filter((r) => r.parent_run_ref === out.run.ref)).toHaveLength(0);
    // an explicit staged:false is the same
    const off = await c.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, staged: false }, 'plain-2');
    expect('staged_run_ref' in off).toBe(false);
  });

  test('fails closed: invalid flag, flag off, no playbook, unknown playbook, depth < 1', async () => {
    const s = setup();
    expect(await code(() => s.dispatch({ staged: 'yes' }))).toBe('invalid_argument');
    expect(await code(() => s.dispatch({ playbook_id: undefined }))).toBe('playbook_required');
    expect(await code(() => s.dispatch({ playbook_id: 'nope' }))).toBe('invalid_argument');
    s.team.policy.max_subagent_depth = 0;
    expect(await code(() => s.dispatch())).toBe('subagent_depth_exceeded');
    s.team.policy.max_subagent_depth = 1;
    process.env.LARES_ROUTINES_ENABLED = 'false';
    expect(await code(() => s.dispatch())).toBe('staged_playbook_disabled');
    // nothing was started by any rejected dispatch
    expect([...s.c.store.runs.values()].filter((r) => r.team_ref === s.team.team_ref && r.trigger === 'team_dispatch')).toHaveLength(0);
  });

  test('capability flag staged_playbook_v1 sits next to routines_v1', () => {
    const c = createSeededControlPlane(undefined, owner);
    expect(c.capabilities(owner).features).toMatchObject({ routines_v1: true, staged_playbook_v1: true });
    process.env.LARES_ROUTINES_ENABLED = 'false';
    expect(c.capabilities(owner).features).toMatchObject({ routines_v1: false, staged_playbook_v1: false });
  });
});

describe('stage advancement', () => {
  test('3 stages run end to end: handoffs in the run tree, members mapped, ends without completing the goal', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    const root = out.run.ref;
    let r = s.get(ref);
    expect(r).toMatchObject({ schema: 'lares.staged_run.v1', team_ref: s.team.team_ref, root_run_ref: root, playbook_id: 't-linear', state: 'running', revision: expect.any(Number) });
    expect(states(r)).toBe('running,pending,pending');
    expect(r.stages[0]).toMatchObject({ run_ref: root, member_ref: s.lead });
    expect(r.stages[0]).not.toHaveProperty('owner_ref');
    expect(JSON.stringify(r)).not.toContain('ORIGINAL BRIEF'); // server-only bookkeeping never leaks

    // stage 1 (lead run) ends -> handoff packet, stage 2 starts as a depth-1 child of the root
    await s.setRun(root, 'completed');
    r = s.get(ref);
    expect(states(r)).toBe('ended,running,pending');
    expect(r.stages[0]!.handoff_ref).toBeTruthy();
    const dig = s.c.store.runs.get(r.stages[1]!.run_ref!)!;
    expect(dig).toMatchObject({ parent_run_ref: root, depth: 1, role: 'researcher', team_ref: s.team.team_ref, playbook_id: 't-linear' });
    expect(dig.bot_ref).toBe(s.lead); // no member with the researcher capability -> lead
    expect(dig.summary).toContain('do dig');
    expect(dig.summary).toContain('ORIGINAL BRIEF');
    expect(dig.summary).toContain('dig-notes');
    expect(dig.summary).toContain('Previous stage handoff');
    expect(r.stages[1]!.member_ref).toBe(s.lead);

    await s.setRun(dig.ref, 'completed');
    r = s.get(ref);
    expect(states(r)).toBe('ended,ended,running');
    const check = s.c.store.runs.get(r.stages[2]!.run_ref!)!;
    expect(check).toMatchObject({ role: 'reviewer', depth: 1, parent_run_ref: root });
    expect(check.bot_ref).toBe(s.reviewer); // reviewer stage -> member with role reviewer
    expect(r.stages[2]!.member_ref).toBe(s.reviewer);

    await s.setRun(check.ref, 'completed');
    r = s.get(ref);
    expect(r.state).toBe('ended');
    expect(states(r)).toBe('ended,ended,ended');
    expect(r.current_stage_id).toBeUndefined();

    const tree = s.c.getRunTree(owner, check.ref);
    expect(tree.root_run_ref).toBe(root);
    expect(tree.handoffs.map((h) => h.stage_id)).toEqual(['plan', 'dig', 'check']);
    expect(tree.handoffs.map((h) => h.handoff_ref)).toEqual(r.stages.map((x) => x.handoff_ref!));
    expect(tree.handoffs[0]).toMatchObject({ from_run_ref: root, to_role: 'researcher', root_run_ref: root });
    // "ended" means the sessions ended; the goal is never completed from here
    expect(s.c.getGoal(owner, s.goal.ref)!.status).not.toBe('completed');
    expect(s.c.getGoal(owner, s.goal.ref)).not.toHaveProperty('completion_evidence');
  });

  test('the sweep alone advances when the event was missed; a re-sweep is idempotent', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    s.c.store.runs.get(out.run.ref)!.status = 'completed'; // no event emitted
    await s.staged.sweep(owner);
    await s.staged.sweep(owner);
    const r = s.get(ref);
    expect(states(r)).toBe('ended,running,pending');
    expect([...s.c.store.runs.values()].filter((x) => x.parent_run_ref === out.run.ref)).toHaveLength(1);
    expect(s.c.getRunTree(owner, out.run.ref).handoffs).toHaveLength(1);
  });

  test('events emitted for staged_run.updated and chat messages posted', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    await s.setRun(out.run.ref, 'completed');
    const types = s.c.store.events.map((e) => e.event_type);
    expect(types).toContain('staged_run.created');
    expect(types.filter((t) => t === 'staged_run.updated').length).toBeGreaterThanOrEqual(2);
    const msgs = s.c.listTeamMessages(owner, s.team.team_ref) as { items?: { body: string }[]; messages?: { body: string }[] };
    const bodies = (msgs.items ?? msgs.messages ?? []).map((m) => m.body).join('\n');
    expect(bodies).toContain('分阶段执行');
    expect(bodies).toContain('已启动');
  });
});

describe('gates', () => {
  test('a stage above the approval ceiling waits; approve starts it with feedback in the brief', async () => {
    const s = setup(); // ceiling 1; bug-hunt-verify stage 2 (implementer) is tier 2 + checkpoint
    const out = await s.dispatch({ playbook_id: 'bug-hunt-verify' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    let r = s.get(ref);
    expect(r.state).toBe('waiting_gate');
    expect(states(r)).toBe('ended,waiting_gate,pending');
    expect(r.stages[1]!.gate?.reason).toContain('approval tier 2');
    expect(r.current_stage_id).toBe(r.stages[1]!.stage_id);
    expect([...s.c.store.runs.values()].filter((x) => x.parent_run_ref === out.run.ref)).toHaveLength(0); // nothing started

    expect(await code(() => s.staged.gate(owner, ref, r.stages[1]!.stage_id, { decision: 'maybe' }))).toBe('invalid_argument');
    expect(await code(() => s.staged.gate('mallory', ref, r.stages[1]!.stage_id, { decision: 'approve' }))).toBe('not_found');
    r = await s.staged.gate(owner, ref, r.stages[1]!.stage_id, { decision: 'approve', feedback: 'mind the migration' });
    expect(r.stages[1]).toMatchObject({ state: 'running', gate: { decision: 'approve', decided_by: owner } });
    expect(r.stages[1]!.gate!.decided_at).toBeTruthy();
    expect(s.c.store.runs.get(r.stages[1]!.run_ref!)!.summary).toContain('mind the migration');
    // double click is a no-op, a contradicting decision is a conflict
    expect((await s.staged.gate(owner, ref, r.stages[1]!.stage_id, { decision: 'approve' })).revision).toBe(r.revision);
    expect(await code(() => s.staged.gate(owner, ref, r.stages[1]!.stage_id, { decision: 'reject' }))).toBe('stage_not_waiting_gate');

    // after the gated stage, the verifier (tier 1, no checkpoint requirement) follows without a gate
    await s.setRun(r.stages[1]!.run_ref!, 'completed');
    r = s.get(ref);
    expect(states(r)).toBe('ended,ended,running');
  });

  test('reject terminates: remaining stages cancelled and nothing more starts', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 'bug-hunt-verify' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    const r = await s.staged.gate(owner, ref, s.get(ref).stages[1]!.stage_id, { decision: 'reject', feedback: 'too risky' });
    expect(r.state).toBe('cancelled');
    expect(states(r)).toBe('ended,cancelled,cancelled');
    expect(r.stages[1]).toMatchObject({ gate: { decision: 'reject', decided_by: owner }, reason: 'rejected: too risky' });
    await s.staged.sweep(owner);
    expect([...s.c.store.runs.values()].filter((x) => x.parent_run_ref === out.run.ref)).toHaveLength(0);
    expect(await code(() => s.staged.retry(owner, ref, r.stages[1]!.stage_id, 'k'))).toBe('stage_not_failed');
  });

  test('a ceiling that allows the tier removes the gate (checkpoint requirement still gates)', async () => {
    const s = setup({ approval_tier_ceiling: 2 });
    const out = await s.dispatch({ playbook_id: 'bug-hunt-verify' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    const r = s.get(ref);
    expect(r.stages[1]!.state).toBe('waiting_gate');
    expect(r.stages[1]!.gate?.reason).toContain('checkpoint');
  });
});

describe('failure, retry, reconcile', () => {
  test('a failed stage is never auto-retried; explicit retry needs an Idempotency-Key and starts a fresh run', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    const first = s.get(ref).stages[1]!.run_ref!;
    await s.setRun(first, 'failed');
    let r = s.get(ref);
    expect(r.state).toBe('failed');
    expect(states(r)).toBe('ended,failed,pending');
    expect(r.stages[1]!.reason).toBe('run_failed');
    const before = s.c.store.runs.size;
    await s.staged.sweep(owner); await s.staged.sweep(owner);
    expect(s.c.store.runs.size).toBe(before); // no automatic retry

    expect(await code(() => s.staged.retry(owner, ref, 'dig', undefined))).toBe('idempotency_key_required');
    expect(await code(() => s.staged.retry(owner, ref, 'plan', 'k1'))).toBe('stage_not_failed');
    r = await s.staged.retry(owner, ref, 'dig', 'retry-1');
    expect(r.state).toBe('running');
    const second = r.stages[1]!.run_ref!;
    expect(second).not.toBe(first);
    expect(s.c.store.runs.size).toBe(before + 1);
    // replaying the same key does not start another run
    r = await s.staged.retry(owner, ref, 'dig', 'retry-1');
    expect(r.stages[1]!.run_ref).toBe(second);
    expect(s.c.store.runs.size).toBe(before + 1);

    await s.setRun(second, 'completed');
    await s.setRun(s.get(ref).stages[2]!.run_ref!, 'completed');
    expect(s.get(ref).state).toBe('ended');
  });

  test('an unknown stage run becomes needs_reconcile, is never retried or re-sent, and resumes after a terminal status', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    const dig = s.get(ref).stages[1]!.run_ref!;
    await s.setRun(dig, 'unknown');
    let r = s.get(ref);
    expect(r.state).toBe('needs_reconcile');
    expect(r.stages[1]).toMatchObject({ state: 'needs_reconcile', reason: 'run_status:unknown' });
    const before = s.c.store.runs.size;
    await s.staged.sweep(owner); await s.staged.sweep(owner);
    expect(s.c.store.runs.size).toBe(before);
    expect(await code(() => s.staged.retry(owner, ref, 'dig', 'k'))).toBe('stage_needs_reconcile');
    expect(states(s.get(ref))).toBe('ended,needs_reconcile,pending');

    // reconcile reaches a terminal status -> the staged run resumes
    await s.setRun(dig, 'completed');
    r = s.get(ref);
    expect(r.state).toBe('running');
    expect(states(r)).toBe('ended,ended,running');
    expect(r.stages[1]!.reason).toBeUndefined();
  });

  test('reconcile that ends in failure moves the stage to failed (no retry storm)', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'reconcile_required');
    expect(s.get(ref).state).toBe('needs_reconcile');
    await s.setRun(out.run.ref, 'cancelled');
    expect(s.get(ref)).toMatchObject({ state: 'failed' });
    expect(s.c.store.runs.size).toBe([...s.c.store.runs.values()].length);
    expect([...s.c.store.runs.values()].filter((x) => x.parent_run_ref === out.run.ref)).toHaveLength(0);
  });

  test('depth limit fails closed: the staged run fails with the reason and starts nothing', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    s.team.policy.max_subagent_depth = 0; // tightened after dispatch (e.g. env or edit)
    await s.setRun(out.run.ref, 'completed');
    const r = s.get(ref);
    expect(r.state).toBe('failed');
    expect(r.stages[1]).toMatchObject({ state: 'failed' });
    expect(r.stages[1]!.reason).toContain('subagent_depth_exceeded');
    expect([...s.c.store.runs.values()].filter((x) => x.parent_run_ref === out.run.ref)).toHaveLength(0);
  });

  test('startStageRun keeps spawnSubagent semantics intact (parent must be active there, not here)', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear', staged: false });
    s.c.store.runs.get(out.run.ref)!.status = 'completed';
    expect(await code(() => s.c.spawnSubagent(owner, out.run.ref, {}, 'sp-1'))).toBe('parent_run_not_active');
    const res = await s.c.startStageRun(owner, out.run.ref, { brief: 'x', role: 'researcher' }, 'st-1');
    expect(res.run).toMatchObject({ parent_run_ref: out.run.ref, depth: 1, role: 'researcher' });
    expect((await s.c.startStageRun(owner, out.run.ref, { brief: 'x', role: 'researcher' }, 'st-1')).run.ref).toBe(res.run.ref); // replay
  });
});

describe('concurrency', () => {
  test('same-order stages run in parallel but never above max_concurrent_runs; the rest wait for a sweep', async () => {
    const s = setup({ max_concurrent_runs: 2 });
    const out = await s.dispatch({ playbook_id: 't-fanout' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    let r = s.get(ref);
    expect(states(r)).toBe('ended,running,running,pending,pending');
    const active = () => [...s.c.store.runs.values()].filter((x) => x.team_ref === s.team.team_ref && ['accepted', 'running', 'waiting_approval'].includes(x.status) && x.parent_run_ref === out.run.ref).length;
    expect(active()).toBe(2);
    await s.staged.sweep(owner);
    expect(active()).toBe(2); // still bounded
    // the writer member (capability implementer) took the parallel implementer stages
    expect(r.stages[1]!.member_ref).toBe(s.writer);

    await s.setRun(r.stages[1]!.run_ref!, 'completed');
    r = s.get(ref);
    expect(states(r)).toBe('ended,ended,running,running,pending');
    expect(active()).toBe(2);
    await s.setRun(r.stages[2]!.run_ref!, 'completed');
    await s.setRun(s.get(ref).stages[3]!.run_ref!, 'completed');
    r = s.get(ref);
    // the verifier group starts only after the whole parallel group ended
    expect(states(r)).toBe('ended,ended,ended,ended,running');
    expect(r.stages[4]!.member_ref).toBe(s.reviewer);
  });

  test('capacity exhausted by other work: the stage stays pending (not failed) and starts on a later sweep', async () => {
    const s = setup({ max_concurrent_runs: 1 });
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    const extra = await s.c.startRun(owner, s.goal, 'lead', 'user', `x-${crypto.randomUUID()}`, { team_ref: s.team.team_ref, bot_ref: s.lead });
    await s.setRun(out.run.ref, 'completed');
    expect(states(s.get(ref))).toBe('ended,pending,pending');
    expect(s.get(ref).state).toBe('running');
    await s.setRun(extra.ref, 'completed');
    await s.staged.sweep(owner);
    expect(states(s.get(ref))).toBe('ended,running,pending');
  });
});

describe('cancel', () => {
  test('cancels pending/waiting stages and stops the running one through the existing stop path', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 't-linear' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    const dig = s.get(ref).stages[1]!.run_ref!;
    const r = await s.staged.cancel(owner, ref);
    expect(r.state).toBe('cancelled');
    expect(states(r)).toBe('ended,cancelled,cancelled');
    expect(s.c.store.runs.get(dig)!.status).toBe('cancelled');
    await s.staged.sweep(owner);
    expect(states(s.get(ref))).toBe('ended,cancelled,cancelled');
    expect(await code(() => s.staged.cancel('mallory', ref))).toBe('not_found');
  });

  test('cancelling a gate-waiting run and an already ended run', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 'bug-hunt-verify' });
    const ref = (out as { staged_run_ref: string }).staged_run_ref;
    await s.setRun(out.run.ref, 'completed');
    expect(s.get(ref).state).toBe('waiting_gate');
    expect((await s.staged.cancel(owner, ref)).state).toBe('cancelled');

    const t = setup();
    const o2 = await t.dispatch({ playbook_id: 'daily-triage-digest' });
    const r2 = (o2 as { staged_run_ref: string }).staged_run_ref;
    await t.setRun(o2.run.ref, 'completed');
    expect(t.get(r2).state).toBe('ended'); // single-stage playbook: the lead run is the only stage
    expect(await code(() => t.staged.cancel(owner, r2))).toBe('staged_run_terminal');
  });
});

describe('HTTP', () => {
  test('list envelope, get, gate, retry, cancel, owner isolation', async () => {
    const s = setup();
    const srv = createServer(s.c, 0, '127.0.0.1');
    const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, user = owner) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-ref': user, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      const d = await call('POST', `/v1/agent-teams/${s.team.team_ref}/dispatch`, { goal_ref: s.goal.ref, brief: 'b', playbook_id: 'bug-hunt-verify', staged: true }, { 'idempotency-key': 'http-d1' });
      expect(d.status).toBeLessThan(300);
      const dj = (await d.json()) as { staged_run_ref: string; run: { ref: string } };
      const ref = dj.staged_run_ref;
      expect(ref).toBeTruthy();

      const list = (await (await call('GET', `/v1/agent-teams/${s.team.team_ref}/staged-runs`)).json()) as { items: { staged_run_ref: string }[]; total: number };
      expect(list).toMatchObject({ total: 1 });
      expect(list.items[0]!.staged_run_ref).toBe(ref);
      expect(((await (await call('GET', `/v1/staged-runs/${ref}`)).json()) as { schema: string }).schema).toBe('lares.staged_run.v1');
      expect((await call('GET', `/v1/staged-runs/${ref}`, undefined, {}, 'mallory')).status).toBe(404);
      expect((await call('GET', `/v1/agent-teams/${s.team.team_ref}/staged-runs`, undefined, {}, 'mallory')).status).toBe(404);

      await s.setRun(dj.run.ref, 'completed');
      const stageId = s.get(ref).stages[1]!.stage_id;
      expect((await call('POST', `/v1/staged-runs/${ref}/stages/${stageId}/gate`, { decision: 'nope' })).status).toBe(400);
      const ok = await call('POST', `/v1/staged-runs/${ref}/stages/${stageId}/gate`, { decision: 'approve' });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { stages: { state: string }[] }).stages[1]!.state).toBe('running');

      await s.setRun(s.get(ref).stages[1]!.run_ref!, 'failed');
      expect((await call('POST', `/v1/staged-runs/${ref}/stages/${stageId}/retry`, {})).status).toBe(400);
      const retried = await call('POST', `/v1/staged-runs/${ref}/stages/${stageId}/retry`, {}, { 'idempotency-key': 'http-r1' });
      expect(retried.status).toBe(200);
      expect(((await retried.json()) as { state: string }).state).toBe('running');
      const cancelled = await call('POST', `/v1/staged-runs/${ref}/cancel`, {});
      expect(cancelled.status).toBe(200);
      expect(((await cancelled.json()) as { state: string }).state).toBe('cancelled');
      expect((await call('DELETE', `/v1/staged-runs/${ref}`)).status).toBe(405);
    } finally { srv.stop(true); }
  });
});

describe('routine team target', () => {
  test('target.staged is passed through; the firing records staged_run_ref and stays running until the staged run ends', async () => {
    const s = setup();
    const svc = routinesFor(s.c);
    const r = svc.create(owner, { display_name: 'Staged nightly', prompt: 'ship', target: { kind: 'team', ref: s.team.team_ref, playbook_id: 't-linear', staged: true }, triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }], overlap: 'skip' });
    const fired = await svc.runNow(owner, r.routine_ref, 'go-1');
    expect(fired.decision).toBe('fired');
    const f = svc.firings(owner, r.routine_ref).items[0]!;
    expect(f.staged_run_ref).toBeTruthy();
    expect(s.get(f.staged_run_ref!).root_run_ref).toBe(fired.run_ref!);
    expect(f.outcome).toBe('running');

    await s.setRun(fired.run_ref!, 'completed'); // stage 1 ended: the work is NOT over
    expect(svc.firings(owner, r.routine_ref).items[0]!.outcome).toBe('running');
    // the staged run holds the team between stages, so a second firing cannot start another staged run
    expect((await svc.runNow(owner, r.routine_ref, 'go-2')).decision).toBe('skipped_overlap');

    const sr = s.get(f.staged_run_ref!);
    await s.setRun(sr.stages[1]!.run_ref!, 'completed');
    await s.setRun(s.get(f.staged_run_ref!).stages[2]!.run_ref!, 'completed');
    expect(s.get(f.staged_run_ref!).state).toBe('ended');
    expect(svc.firings(owner, r.routine_ref).items.find((x) => x.slot_key === 'manual:go-1')).toMatchObject({ outcome: 'session_ended' });
  });

  test('without a playbook a staged routine fails closed as start_failed (and an unstaged routine is unchanged)', async () => {
    const s = setup();
    const svc = routinesFor(s.c);
    const bad = svc.create(owner, { display_name: 'No playbook', prompt: 'x', target: { kind: 'team', ref: s.team.team_ref, staged: true }, triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }] });
    s.c.store.runs.forEach(() => {});
    const res = await svc.runNow(owner, bad.routine_ref, 'k');
    expect(res.decision).toBe('start_failed');
    expect(svc.firings(owner, bad.routine_ref).items[0]!.reason).toContain('playbook_required');
    const plain = svc.create(owner, { display_name: 'Plain', prompt: 'x', target: { kind: 'team', ref: s.team.team_ref }, triggers: [{ kind: 'cron', expr: '*/5 * * * *', timezone: 'UTC' }] });
    const ok = await svc.runNow(owner, plain.routine_ref, 'k');
    expect(ok.decision).toBe('fired');
    expect(svc.firings(owner, plain.routine_ref).items[0]!.staged_run_ref).toBeUndefined();
  });
});

describe('persistence (PGlite)', () => {
  test('staged runs survive a restart and an unconfirmed stage start becomes needs_reconcile, never a re-start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-staged-'));
    try {
      const db1 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c1 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await stagedFor(c1).attachDb(db1.db);
      const staged1 = stagedFor(c1);
      staged1.playbookLookup = (id) => [LINEAR].find((p) => p.playbook_id === id);
      const lead = c1.createBot(owner, { display_name: 'PLead' }, 'k-pl').bot.bot_ref;
      const team = c1.createTeam(owner, { display_name: 'PT', lead_bot_ref: lead, policy: { budget_units: 50 } }, 'kt-p');
      const goal = c1.createGoal(owner, { title: 'g', success_criteria: 'c' }, 'g-p');
      const out = await c1.dispatchToTeam(owner, team.team_ref, { goal_ref: goal.ref, playbook_id: 't-linear', staged: true, brief: 'persist' }, 'd-p');
      const ref = (out as { staged_run_ref: string }).staged_run_ref;
      c1.store.runs.get(out.run.ref)!.status = 'completed';
      await staged1.sweep(owner);
      const snap = staged1.get(owner, ref);
      expect(snap.stages.map((s) => s.state)).toEqual(['ended', 'running', 'pending']);
      await staged1.settle();
      await db1.close();

      const db2 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c2 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await stagedFor(c2).attachDb(db2.db);
      const staged2 = stagedFor(c2);
      expect(staged2.get(owner, ref)).toEqual(snap);
      expect(staged2.store.stagedRefForRun(snap.stages[1]!.run_ref!)).toBe(ref);
      expect(staged2.store.byRoot(out.run.ref)?.staged_run_ref).toBe(ref);

      // the new process does not have the stage run (state lost) -> never re-started, only flagged for reconcile
      await staged2.sweep(owner);
      const after = staged2.get(owner, ref);
      expect(after.state).toBe('needs_reconcile');
      expect(after.stages[1]!.reason).toContain('run_missing');
      expect(c2.store.runs.size).toBe(0);
      await staged2.settle();
      await db2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('stage worktree isolation', () => {
  test('research-implement-review: implementer gets an isolated lease, reviewer inherits it read-only', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 'research-implement-review' });
    const ref = out.staged_run_ref!;
    const stageRun = (id: string) => s.get(ref).stages.find((x) => x.stage_id === id)!.run_ref!;
    await s.setRun(out.run.ref, 'completed');
    await s.setRun(stageRun('scout-research'), 'completed');
    expect(s.get(ref).stages.find((x) => x.stage_id === 'isolated-implement')!.state).toBe('waiting_gate');
    await s.staged.gate(owner, ref, 'isolated-implement', { decision: 'approve' });
    await s.staged.idle();

    const impl = s.c.store.runs.get(stageRun('isolated-implement'))!;
    expect(impl.worktree_mode).toBe('isolated_worktree');
    expect(impl.worktree_ref).toMatch(/^wt_/);
    const lease = s.c.store.worktrees.get(impl.worktree_ref!)!;
    expect(lease.active_writer_run_ref).toBe(impl.ref);
    expect(lease.branch).toBe(`wt/${ref}/isolated-implement`);
    const scout = s.c.store.runs.get(stageRun('scout-research'))!;
    expect(scout.worktree_mode).toBe('inherit_readonly');

    await s.setRun(impl.ref, 'completed');
    const review = s.c.store.runs.get(stageRun('independent-review'))!;
    expect(review.worktree_mode).toBe('inherit_readonly');
    expect(review.worktree_ref).toBe(impl.worktree_ref);
    expect(lease.readonly_run_refs).toContain(review.ref);
    const pub = s.get(ref).stages.find((x) => x.stage_id === 'independent-review')!;
    expect(pub).toMatchObject({ worktree_mode: 'inherit_readonly', worktree_ref: impl.worktree_ref });
  });

  test('retrying a failed isolated stage reuses the same branch lease', async () => {
    const s = setup();
    const out = await s.dispatch({ playbook_id: 'research-implement-review' });
    const ref = out.staged_run_ref!;
    const stageRun = (id: string) => s.get(ref).stages.find((x) => x.stage_id === id)!.run_ref!;
    await s.setRun(out.run.ref, 'completed');
    await s.setRun(stageRun('scout-research'), 'completed');
    await s.staged.gate(owner, ref, 'isolated-implement', { decision: 'approve' });
    await s.staged.idle();
    const first = s.c.store.runs.get(stageRun('isolated-implement'))!;
    await s.setRun(first.ref, 'failed');
    await s.staged.retry(owner, ref, 'isolated-implement', 'retry-1');
    await s.staged.idle();
    const second = s.c.store.runs.get(stageRun('isolated-implement'))!;
    expect(second.ref).not.toBe(first.ref);
    expect(second.worktree_ref).toBe(first.worktree_ref);
    expect(s.c.store.worktrees.get(second.worktree_ref!)!.active_writer_run_ref).toBe(second.ref);
  });
});
