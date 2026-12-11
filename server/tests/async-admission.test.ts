import { afterEach, describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';

const owner = 'yeisme';
const priorAsyncWorker = process.env.PA_ASYNC_WORKER;

afterEach(() => {
  if (priorAsyncWorker === undefined) delete process.env.PA_ASYNC_WORKER;
  else process.env.PA_ASYNC_WORKER = priorAsyncWorker;
});

describe('bounded async admission projection', () => {
  test('queues team dispatch after concurrency is claimed and projects reservations', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 2;

    const first = await control.dispatchToTeam(owner, team.team_ref, {}, 'async-team-1');
    const second = await control.dispatchToTeam(owner, team.team_ref, {}, 'async-team-2');

    expect(first.run.queue_state).toBe('claimed');
    expect(second.run.status).toBe('accepted');
    expect(second.run.queue_state).toBe('queued');
    expect(control.getTeam(owner, team.team_ref).usage).toMatchObject({
      active_runs: 1,
      queued_runs: 1,
      budget_reserved: 2,
      max_queued_runs: 2,
    });
    expect(control.queueSummary(owner, { team_ref: team.team_ref })).toMatchObject({
      active_runs: 1,
      queued_runs: 1,
      budget_reserved: 2,
      max_queued_runs: 2,
    });
  });

  test('subagent admission also uses queue capacity without changing unknown reconciliation', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 2;

    const parent = await control.dispatchToTeam(owner, team.team_ref, {}, 'async-parent');
    const child = await control.spawnSubagent(owner, parent.run.ref, { brief: 'queued child' }, 'async-child');
    expect(child.run.queue_state).toBe('queued');
    expect(child.run.status).toBe('accepted');

    child.run.status = 'unknown';
    child.run.queue_state = 'unknown';
    child.run.hermes_run_id = 'unconfirmed-child';
    const reconciled = await control.reconcile(owner, child.run.ref);
    expect(reconciled?.status).toBe('completed');
    expect(reconciled?.queue_state).toBe('completed');
  });

  test('default mode keeps synchronous fake admission behavior', async () => {
    delete process.env.PA_ASYNC_WORKER;
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    const first = await control.dispatchToTeam(owner, team.team_ref, {}, 'sync-first');
    expect(first.run.queue_state).toBe('claimed');
    await expect(control.dispatchToTeam(owner, team.team_ref, {}, 'sync-second')).rejects.toMatchObject({ code: 'team_capacity_exceeded' });
  });
});
