import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { ControlPlaneApiError, createSeededControlPlane, createServer } from '../src/core.js';
import { FakeHerdrCoreClient } from '../src/runtime/herdr-core.js';

const owner = 'yeisme';

const asyncCode = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('Herdr Core ecosystem orchestration & fault isolation', () => {
  test('T1.1 parent-child terminal delegation up to depth 2 and rejects depth 3', async () => {
    const hc = new FakeHerdrCoreClient();
    const cp = createSeededControlPlane(undefined, owner);
    cp.updateTeam(owner, 'team_daily_steward', { policy: { max_concurrent_runs: 6, max_subagent_depth: 2 } });

    const { run: leadRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      {
        brief: 'Coordinate feature implementation and review',
        runtime_ref: 'rt_herdr_core',
        template_name: 'pa-lead',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/pa-herdr-team',
      },
      'idem_herdr_dispatch_1',
    );
    expect(leadRun.runtime_ref).toBe('rt_herdr_core');
    expect(leadRun.herdr_terminal_id).toBe('t1');
    expect(leadRun.worktree_ref).toBeDefined();

    // Spawn depth=1 researcher and implementer subagents
    const { run: resSub } = await cp.spawnSubagent(
      owner,
      leadRun.ref,
      {
        brief: 'Inspect existing contracts',
        role: 'researcher',
        worktree_mode: 'inherit_readonly',
      },
      'idem_sub_res_1',
    );
    expect(resSub.depth).toBe(1);
    expect(resSub.herdr_terminal_id).toBe('t2');
    expect(resSub.worktree_ref).toBe(leadRun.worktree_ref);
    expect(cp.herdrCore.getTerminal('t2')?.parent_terminal_id).toBe('t1');

    const { run: implSub } = await cp.spawnSubagent(
      owner,
      leadRun.ref,
      {
        brief: 'Implement slice in dedicated worktree',
        role: 'implementer',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/pa-herdr-impl',
      },
      'idem_sub_impl_1',
    );
    expect(implSub.depth).toBe(1);
    expect(implSub.herdr_terminal_id).toBe('t3');
    expect(implSub.worktree_ref).not.toBe(leadRun.worktree_ref);

    // Spawn depth=2 reviewer helper under implementer
    const { run: revSub } = await cp.spawnSubagent(
      owner,
      implSub.ref,
      {
        brief: 'Review implementer diff',
        role: 'reviewer',
        worktree_mode: 'inherit_readonly',
      },
      'idem_sub_rev_2',
    );
    expect(revSub.depth).toBe(2);
    expect(revSub.herdr_terminal_id).toBe('t4');
    expect(cp.herdrCore.getTerminal('t4')?.parent_terminal_id).toBe('t3');

    // Depth 3 must be rejected with subagent_depth_exceeded
    expect(
      await asyncCode(() =>
        cp.spawnSubagent(owner, revSub.ref, { brief: 'Too deep', role: 'verifier' }, 'idem_sub_3'),
      ),
    ).toBe('subagent_depth_exceeded');

    // Family events on leadRun include depth 1 and depth 2 descendants
    const familyEvents = cp.listRunEvents(owner, leadRun.ref)!;
    expect(familyEvents.some((e) => e.data.child_run_ref === revSub.ref)).toBe(true);
    void hc;
  });

  test('T1.2 OSC 7501 status stream, turn finalization, and sequence gap events_lost recovery', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const { run: leadRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Check OSC 7501 lifecycle', runtime_ref: 'rt_herdr_core' },
      'idem_osc_1',
    );
    const termId = leadRun.herdr_terminal_id!;

    // Report blocked via OSC 7501
    const blockedRes = cp.ingestHerdrEvent(owner, {
      seq: 2,
      type: 'status',
      terminal_id: termId,
      osc_state: 'blocked',
      message: 'Waiting for confirmation on schema migration',
    });
    expect(blockedRes.pane.state).toBe('blocked');
    expect(blockedRes.pane.attention?.needs_you).toBe(true);

    // Sequence gap (jump from 2 to 9) triggers events_lost
    const gapRes = cp.ingestHerdrEvent(owner, {
      seq: 9,
      type: 'status',
      terminal_id: termId,
      osc_state: 'working',
    });
    expect(gapRes.pane.state).toBe('events_lost');
    expect(gapRes.pane.events_lost).toBe(true);
    expect(gapRes.event.event_type).toBe('herdr.events_lost');

    // Next monotonic seq 10 recovers and reports done -> finalizes run turn without completing Goal
    const doneRes = cp.ingestHerdrEvent(owner, {
      seq: 10,
      type: 'status',
      terminal_id: termId,
      osc_state: 'done',
      message: 'All checks passed',
    });
    expect(doneRes.pane.events_lost).toBe(false);
    expect(doneRes.run?.status).toBe('completed');
    expect(doneRes.run?.turn_status).toBe('settled');
    expect(cp.getGoal(owner, leadRun.goal_ref)!.status).not.toBe('completed');
  });

  test('T1.3 Herdr socket disconnect fault isolation & process lost before settle maps to unknown', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const fakeHc = cp.herdrCore as FakeHerdrCoreClient;

    const { run: activeRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Run before disconnect', runtime_ref: 'rt_herdr_core' },
      'idem_iso_1',
    );
    expect(activeRun.status).toBe('running');

    // Disconnect Herdr socket: active run must NOT become failed
    fakeHc.connected = false;
    const probe = cp.runtimes.get('rt_herdr_core')!.probe();
    expect(probe.state).toBe('error');
    expect(cp.store.runs.get(activeRun.ref)!.status).toBe('running');

    // New spawn while socket disconnected degrades to unknown & emits observability_disconnected
    const { run: degradedRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Spawn while socket down', runtime_ref: 'rt_herdr_core' },
      'idem_iso_2',
    );
    expect(degradedRun.status).toBe('unknown');
    const eventTypes = cp.eventsSince(owner, 0).map((e) => e.event_type);
    expect(eventTypes).toContain('herdr.observability_disconnected');

    // Reconnect and simulate process lost before settle on activeRun -> becomes unknown (reconcile-only)
    fakeHc.connected = true;
    cp.ingestHerdrEvent(owner, {
      seq: 2,
      type: 'lost',
      terminal_id: activeRun.herdr_terminal_id,
      reason: 'signaled',
    });
    expect(cp.store.runs.get(activeRun.ref)!.status).toBe('unknown');

    // The lost terminal is removed from the authoritative snapshot; stale cache
    // must not be accepted as success evidence during reconciliation.
    fakeHc.removeTerminal(activeRun.herdr_terminal_id!);
    const reconciled = await cp.reconcile(owner, activeRun.ref);
    expect(reconciled?.status).not.toBe('completed');
    expect(reconciled?.reconcile_outcome).toBe('confirmed_not_applied');
  });

  test('H3 authoritative terminal disappearance enters unknown without external lost event', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const fakeHc = cp.herdrCore as FakeHerdrCoreClient;
    const { run } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Detect natural terminal loss', runtime_ref: 'rt_herdr_core' },
      'idem_liveness_1',
    );
    expect(run.status).toBe('running');
    fakeHc.removeTerminal(run.herdr_terminal_id!);
    await cp.checkHerdrLiveness();
    expect(cp.store.runs.get(run.ref)!.status).toBe('unknown');
    expect(cp.store.runs.get(run.ref)!.summary).toContain('unknown boundary');
  });

  test('T1.4 steer active run and decline subagent approval with feedback continues running', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const { run: parent } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Lead task', runtime_ref: 'rt_herdr_core' },
      'idem_steer_p1',
    );
    const { run: child } = await cp.spawnSubagent(
      owner,
      parent.ref,
      { brief: 'Subagent task', role: 'implementer' },
      'idem_steer_c1',
    );

    // Steer child run mid-flight
    const steered = await cp.steerRun(
      owner,
      child.ref,
      { message: 'Focus only on src/runtime/herdr-core.ts' },
      'idem_steer_1',
    );
    expect(steered.run.turn_seq).toBe(2);
    expect(steered.run.summary).toContain('Focus only on src/runtime/herdr-core.ts');

    // Replay with same key returns replayed: true
    const replaySteer = await cp.steerRun(
      owner,
      child.ref,
      { message: 'Focus only on src/runtime/herdr-core.ts' },
      'idem_steer_1',
    );
    expect(replaySteer.replayed).toBe(true);

    // Subagent requests approval -> bubbles to team chat -> decline with feedback keeps child running
    const approval = cp.requestApproval(owner, child.ref, 'impl-worker-1')!;
    expect(approval.parent_run_ref).toBe(parent.ref);
    expect(approval.team_ref).toBe('team_daily_steward');
    expect(cp.store.runs.get(child.ref)!.status).toBe('waiting_approval');

    const decided = cp.decideApproval(
      owner,
      approval.ref,
      'denied',
      'Do not touch database schema; only update runtime adapter.',
    )!;
    expect(decided.status).toBe('denied');
    expect(decided.feedback).toContain('Do not touch database schema');
    // Because feedback was supplied, child is steered and stays running instead of failed!
    const updatedChild = cp.store.runs.get(child.ref)!;
    expect(updatedChild.status).toBe('running');
    expect(updatedChild.turn_seq).toBeGreaterThanOrEqual(3);

    // Wait endpoint checks child status
    const waitStatus = await cp.waitRun(owner, parent.ref, { mode: 'children_all' });
    expect(waitStatus.settled).toBe(false);
    expect(waitStatus.children[0].run_ref).toBe(child.ref);
  });

  test('Herdr HTTP routes (/v1/herdr/templates, /v1/herdr/events, /v1/runs/:ref/steer, /v1/runs/:ref/wait)', async () => {
    const server = createServer(createSeededControlPlane(undefined, owner), 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch('http://localhost:' + server.port + path, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });
    try {
      const tplRes = await call('/v1/herdr/templates');
      expect(tplRes.status).toBe(200);
      const { templates } = (await tplRes.json()) as { templates: { name: string }[] };
      expect(templates.map((t) => t.name)).toContain('pa-lead');
      expect(templates.map((t) => t.name)).toContain('pa-implementer');

      const steerRes = await call('/v1/runs/run_sub_research_05/steer', {
        method: 'POST',
        headers: { 'idempotency-key': 'http_steer_1' },
        body: JSON.stringify({ message: 'Include publication dates in notes' }),
      });
      expect(steerRes.status).toBe(200);

      const waitRes = await call('/v1/runs/run_team_lead_04/wait', {
        method: 'POST',
        body: JSON.stringify({ mode: 'children_any' }),
      });
      expect(waitRes.status).toBe(200);
      const waitJson = (await waitRes.json()) as { children: unknown[] };
      expect(waitJson.children.length).toBeGreaterThanOrEqual(2);
    } finally {
      server.stop();
    }
  });
});
