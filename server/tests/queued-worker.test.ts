import { afterEach, describe, expect, test } from 'bun:test';
import { createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';

const owner = 'yeisme';
const priorAsyncWorker = process.env.PA_ASYNC_WORKER;

afterEach(() => {
  if (priorAsyncWorker === undefined) delete process.env.PA_ASYNC_WORKER;
  else process.env.PA_ASYNC_WORKER = priorAsyncWorker;
});

class CountingHermes extends FakeHermesAdapter {
  stopCalls = 0;

  override async stop(runId: string) {
    this.stopCalls++;
    return super.stop(runId);
  }
}

describe('in-memory async queued worker', () => {
  test('drains by priority and respects team active capacity', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 3;

    const active = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-active');
    const queuedTeam = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-team');
    const queuedSubagent = await control.spawnSubagent(owner, active.run.ref, {}, 'worker-subagent');
    expect(queuedTeam.run.queue_state).toBe('queued');
    expect(queuedSubagent.run.queue_state).toBe('queued');

    await control.stopRun(owner, active.run.ref);
    const drained = await control.drainQueuedRuns(owner, 2);

    expect(drained).toHaveLength(1);
    expect(drained[0].ref).toBe(queuedTeam.run.ref);
    expect(drained[0].queue_state).toBe('claimed');
    expect(drained[0].status).toBe('running');
    expect(queuedSubagent.run.queue_state).toBe('queued');
    expect(control.getTeam(owner, team.team_ref).usage).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
    expect(control.store.events.some((event) => event.event_type === 'run.claimed' && event.aggregate_ref === queuedTeam.run.ref)).toBe(true);
  });

  test('does not claim paused or unknown queued runs, and queued stop is local', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const hermes = new CountingHermes();
    const control = createSeededControlPlane(hermes, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 3;

    const active = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-pause-active');
    const queued = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-pause-queued');
    await control.setTeamState(owner, team.team_ref, 'paused');

    expect(await control.drainQueuedRuns(owner)).toEqual([]);
    expect(queued.run.status).toBe('accepted');
    expect(queued.run.queue_state).toBe('queued');

    const stopped = await control.stopRun(owner, queued.run.ref);
    expect(stopped?.status).toBe('cancelled');
    expect(stopped?.queue_state).toBe('cancelled');
    expect(hermes.stopCalls).toBe(0);
    expect(control.queueSummary(owner, { team_ref: team.team_ref })).toMatchObject({ active_runs: 1, queued_runs: 0, budget_reserved: 1 });

    const unknown = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-unknown-queued').catch(() => undefined);
    expect(unknown).toBeUndefined();
  });

  test('does not automatically re-dispatch unknown runs after a later drain', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 2;

    const active = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-unknown-active');
    const queued = await control.dispatchToTeam(owner, team.team_ref, {}, 'worker-unknown-queued');
    queued.run.status = 'unknown';
    queued.run.queue_state = 'unknown';
    queued.run.hermes_run_id = 'unconfirmed';
    await control.stopRun(owner, active.run.ref);

    expect(await control.drainQueuedRuns(owner)).toEqual([]);
    expect(queued.run.status).toBe('unknown');
    expect(queued.run.queue_state).toBe('unknown');
  });
});
