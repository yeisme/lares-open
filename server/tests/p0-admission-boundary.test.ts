import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createSeededControlPlane, FakeHermesAdapter } from '../src/core.js';
import {
  classifyRunReservation,
  evaluateClaimVerdict,
  evaluateRunAdmission,
  projectBotReservations,
  projectFairQueueReservations,
  projectInteractionLaneReservations,
  projectTeamReservations,
} from '../src/queue/admission-boundary.js';
import { botCapacity } from '../src/queue/assign.js';
import { setGlobalCap } from '../src/queue/limits.js';
import { queueFor } from '../src/queue/service.js';
import { createFairQueue } from '../src/runtime/fair-queue.js';
import { createInteractionLane } from '../src/runtime/interaction-lane.js';
import { teamsFor } from '../src/teams/service.js';

const owner = 'yeisme';
const priorAsyncWorker = process.env.PA_ASYNC_WORKER;

afterEach(() => {
  if (priorAsyncWorker === undefined) delete process.env.PA_ASYNC_WORKER;
  else process.env.PA_ASYNC_WORKER = priorAsyncWorker;
  setGlobalCap(owner, null);
});

describe('P0-1 single admission / reservation / lease boundary', () => {
  test('concurrent same idempotency key replays original receipt without consuming a second slot', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const seeded = createSeededControlPlane(undefined, owner);
    seeded.store.runs.clear();
    const team = seeded.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 4;
    const goal = [...seeded.store.goals.values()].find((g) => g.owner_ref === owner)!;

    let admitCalls = 0;
    const control = new ControlPlane(seeded.store, new FakeHermesAdapter(), undefined, {
      async admitRun(input) {
        admitCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          runRef: input.runRef,
          ownerRef: input.ownerRef,
          status: input.status ?? 'admitted',
          priority: input.priority ?? 0,
          source: input.source ?? 'control_plane',
          correlationRef: input.correlationRef ?? null,
          leaseToken: null,
          leaseUntil: null,
          heartbeatAt: null,
          data: input.data ?? {},
        };
      },
      async claimQueueItem() {
        return undefined;
      },
    });
    seeded.dispose();

    // First occupy the active slot so the next distinct key queues and exercises durable admitRun.
    const active = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'idem-active-1', {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
    });
    expect(active.queue_state).toBe('claimed');

    // Fire 5 concurrent admissions with the SAME idempotency key.
    const sameKey = 'idem-concurrent-same';
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        control.startRun(owner, goal, 'lead', 'team_dispatch', sameKey, {
          team_ref: team.team_ref,
          bot_ref: team.lead_bot_ref,
        }),
      ),
    );

    const uniqueRefs = new Set(results.map((r) => r.ref));
    expect(uniqueRefs.size).toBe(1);
    expect(admitCalls).toBe(1);

    // Subsequent replay after completion also replays without consuming another slot even if queue is full.
    team.policy.max_queued_runs = 1;
    const replayVerdict = evaluateRunAdmission(control.store, {
      owner,
      idempotency_key: sameKey,
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
      enforce_limits: true,
    });
    expect(replayVerdict.decision).toBe('replay');
    if (replayVerdict.decision === 'replay') {
      expect(replayVerdict.existing_run.ref).toBe(results[0]!.ref);
    }

    const teamProj = teamsFor(control).project(team);
    const teamStatus = teamsFor(control).status(owner, team.team_ref)!;
    const summary = control.queueSummary(owner, { team_ref: team.team_ref });
    expect(teamProj.usage).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
    expect(teamStatus.usage).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
    expect(summary).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
  });

  test('concurrent distinct idempotency keys respect concurrency cap and maintain cross-projection parity', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 2;
    team.policy.max_queued_runs = 6;
    const leadBot = control.store.bots.get(team.lead_bot_ref)!;
    leadBot.max_concurrent_runs = 2;
    leadBot.queue_limit = 6;
    const goal = [...control.store.goals.values()].find((g) => g.owner_ref === owner)!;

    const runs = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        control.startRun(owner, goal, 'lead', 'team_dispatch', `idem-distinct-${i}`, {
          team_ref: team.team_ref,
          bot_ref: team.lead_bot_ref,
        }),
      ),
    );

    const uniqueRefs = new Set(runs.map((r) => r.ref));
    expect(uniqueRefs.size).toBe(5);

    const teamCounts = projectTeamReservations(control.store, team.team_ref);
    const botCounts = projectBotReservations(control.store, owner, team.lead_bot_ref);
    const teamProj = teamsFor(control).project(team);
    const teamStatus = teamsFor(control).status(owner, team.team_ref)!;
    const lane = queueFor(control).lane(owner, team.lead_bot_ref);
    const cap = botCapacity(control, owner, team.lead_bot_ref);
    const summary = control.queueSummary(owner, { team_ref: team.team_ref });

    expect(teamCounts).toMatchObject({ active_runs: 2, queued_runs: 3, unknown_runs: 0, budget_reserved: 5, total_reserved: 5 });
    expect(botCounts).toMatchObject({ active_runs: 2, queued_runs: 3, unknown_runs: 0, budget_reserved: 5, total_reserved: 5 });
    expect(teamProj.usage).toMatchObject({ active_runs: 2, queued_runs: 3, budget_reserved: 5 });
    expect(teamStatus.usage).toMatchObject({ active_runs: 2, queued_runs: 3, budget_reserved: 5 });
    expect(summary).toMatchObject({ active_runs: 2, queued_runs: 3, budget_reserved: 5 });
    expect(lane.running.length).toBe(2);
    expect(lane.queued.length).toBe(3);
    expect(cap.running).toBe(2);
    expect(cap.queued).toBe(3);
  });

  test('unknown and reconcile_required retain reservations until reconciled and block claiming', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 4;
    const leadBot = control.store.bots.get(team.lead_bot_ref)!;
    leadBot.max_concurrent_runs = 1;
    const goal = [...control.store.goals.values()].find((g) => g.owner_ref === owner)!;

    const first = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'idem-unk-1', {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
    });
    const second = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'idem-unk-2', {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
    });
    expect(first.queue_state).toBe('claimed');
    expect(second.queue_state).toBe('queued');

    // Transition first run to unknown: must retain active slot & budget reservation.
    first.status = 'unknown';
    first.queue_state = 'unknown';
    expect(classifyRunReservation(first)).toBe('unknown');
    expect(evaluateClaimVerdict(control.store, owner, first)).toMatchObject({ claimable: false });
    expect(evaluateClaimVerdict(control.store, owner, second)).toMatchObject({ claimable: false, reason: 'team_capacity' });
    expect(await control.drainQueuedRuns(owner)).toEqual([]);

    // Same for reconcile_required even if queue_state was never updated from 'queued'.
    first.status = 'reconcile_required';
    first.queue_state = 'queued';
    expect(classifyRunReservation(first)).toBe('unknown');
    expect(projectTeamReservations(control.store, team.team_ref)).toMatchObject({
      active_runs: 1,
      queued_runs: 1,
      unknown_runs: 1,
      budget_reserved: 2,
    });
    expect(teamsFor(control).project(team).usage).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
    expect(teamsFor(control).status(owner, team.team_ref)!.usage).toMatchObject({ active_runs: 1, queued_runs: 1, budget_reserved: 2 });
    expect(teamsFor(control).status(owner, team.team_ref)!.status).toBe('reconcile_required');
    expect(await control.drainQueuedRuns(owner)).toEqual([]);

    // Explicit reconciliation settles first run -> releases reservation -> second run can now be drained.
    first.status = 'completed';
    first.queue_state = 'completed';
    expect(classifyRunReservation(first)).toBe('terminal');
    expect(evaluateClaimVerdict(control.store, owner, second)).toEqual({ claimable: true });

    const drained = await control.drainQueuedRuns(owner);
    expect(drained.map((r) => r.ref)).toEqual([second.ref]);
    expect(teamsFor(control).project(team).usage).toMatchObject({ active_runs: 1, queued_runs: 0, budget_reserved: 1 });
    expect(teamsFor(control).status(owner, team.team_ref)!.usage).toMatchObject({ active_runs: 1, queued_runs: 0, budget_reserved: 1 });
  });

  test('cross-projection parity across FairQueue, InteractionLane, Bot queue, and Team usage', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 1;
    team.policy.max_queued_runs = 4;
    const goal = [...control.store.goals.values()].find((g) => g.owner_ref === owner)!;

    const fq = createFairQueue({ maxItems: 5, quotas: { global: 5 } });
    const lane = createInteractionLane({ owner_ref: owner, thread_kind: 'team', thread_ref: team.team_ref }, { maxQueueDepth: 4 });

    // Admit 2 items across all three primitives: 1 active + 1 queued.
    const r1 = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'parity-1', {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
    });
    const r2 = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'parity-2', {
      team_ref: team.team_ref,
      bot_ref: team.lead_bot_ref,
    });

    fq.admit({ id: 'parity-1', ownerId: owner, teamId: team.team_ref, runtimeId: 'rt', priority: 80 });
    fq.claim();
    fq.admit({ id: 'parity-2', ownerId: owner, teamId: team.team_ref, runtimeId: 'rt', priority: 80 });

    lane.enqueue('parity-1');
    lane.claim();
    lane.enqueue('parity-2');

    const assertAllEqual = (expected: { active_runs: number; queued_runs: number; unknown_runs: number; budget_reserved: number }) => {
      expect(projectTeamReservations(control.store, team.team_ref)).toMatchObject(expected);
      expect(projectBotReservations(control.store, owner, team.lead_bot_ref)).toMatchObject(expected);
      expect(projectFairQueueReservations(fq)).toMatchObject(expected);
      expect(projectInteractionLaneReservations(lane)).toMatchObject(expected);
      expect(teamsFor(control).project(team).usage).toMatchObject({
        active_runs: expected.active_runs,
        queued_runs: expected.queued_runs,
        budget_reserved: expected.budget_reserved,
      });
      expect(teamsFor(control).status(owner, team.team_ref)!.usage).toMatchObject({
        active_runs: expected.active_runs,
        queued_runs: expected.queued_runs,
        budget_reserved: expected.budget_reserved,
      });
      expect(control.queueSummary(owner, { team_ref: team.team_ref })).toMatchObject({
        active_runs: expected.active_runs,
        queued_runs: expected.queued_runs,
        budget_reserved: expected.budget_reserved,
      });
    };

    // Phase 1: 1 active, 1 queued
    assertAllEqual({ active_runs: 1, queued_runs: 1, unknown_runs: 0, budget_reserved: 2 });

    // Phase 2: active transitions to unknown -> reservation retained everywhere
    r1.status = 'unknown';
    r1.queue_state = 'unknown';
    fq.markUnknown('parity-1');
    lane.settle('parity-1', 'unknown');
    assertAllEqual({ active_runs: 1, queued_runs: 1, unknown_runs: 1, budget_reserved: 2 });

    // Phase 3: reconcile unknown -> claim queued
    r1.status = 'completed';
    r1.queue_state = 'completed';
    await control.drainQueuedRuns(owner);
    fq.reconcile('parity-1', 'completed');
    fq.claim();
    lane.recover('parity-1', 'retry_after_reconcile');
    lane.claim();
    assertAllEqual({ active_runs: 1, queued_runs: 0, unknown_runs: 0, budget_reserved: 1 });

    // Phase 4: complete remaining item -> all reservations drop to 0
    r2.status = 'completed';
    r2.queue_state = 'completed';
    fq.settle('parity-2', 'completed');
    lane.settle('parity-2', 'completed');
    assertAllEqual({ active_runs: 0, queued_runs: 0, unknown_runs: 0, budget_reserved: 0 });
  });

  test('global owner cap enforced consistently at admission and drain', async () => {
    process.env.PA_ASYNC_WORKER = 'true';
    const control = createSeededControlPlane(undefined, owner);
    control.store.runs.clear();
    const team = control.store.agentTeams.get('team_daily_steward')!;
    team.policy.max_concurrent_runs = 4;
    team.policy.max_queued_runs = 4;
    setGlobalCap(owner, 1);
    const goal = [...control.store.goals.values()].find((g) => g.owner_ref === owner)!;

    const first = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'global-1', {
      team_ref: team.team_ref,
    });
    const second = await control.startRun(owner, goal, 'lead', 'team_dispatch', 'global-2', {
      team_ref: team.team_ref,
    });

    expect(first.queue_state).toBe('claimed');
    expect(second.queue_state).toBe('queued');
    expect(evaluateClaimVerdict(control.store, owner, second)).toEqual({ claimable: false, reason: 'global_capacity' });
    expect(await control.drainQueuedRuns(owner)).toEqual([]);

    setGlobalCap(owner, 2);
    expect(evaluateClaimVerdict(control.store, owner, second)).toEqual({ claimable: true });
    const drained = await control.drainQueuedRuns(owner);
    expect(drained.map((r) => r.ref)).toEqual([second.ref]);
  });
});
