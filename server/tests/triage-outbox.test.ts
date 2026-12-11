import { describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, createServer } from '../src/core.js';

const owner = 'yeisme';

const asyncCode = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('T3 Attention Triage (Settle/Snooze) & Outbox Effect Worker', () => {
  test('T3.1 Settle & Snooze bidirectional sync with Herdr labels and auto-unsettle on new activity', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const { run } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Triage sync test', runtime_ref: 'rt_herdr_core' },
      'triage_1',
    );
    const termId = run.herdr_terminal_id!;

    // Complete turn so run enters unseen_done (needs_you = true)
    cp.ingestHerdrEvent(owner, {
      seq: 2,
      type: 'status',
      terminal_id: termId,
      osc_state: 'done',
      message: 'Draft ready',
    });
    expect(cp.projectRun(cp.store.runs.get(run.ref)!).attention?.needs_you).toBe(true);
    expect(cp.listInboxTriage(owner).find((i) => i.target_ref === run.ref)?.needs_you).toBe(true);

    // Settle the run -> needs_you becomes false and Herdr terminal label `settled=<ms>:<turn>` is set
    const settled = await cp.settleTriageTarget(owner, 'run', run.ref, { settled: true });
    expect(settled.attention.needs_you).toBe(false);
    expect(settled.attention.settled_at).toBeDefined();
    const termLabels = cp.herdrCore.getTerminal(termId)!.labels;
    expect(termLabels.settled).toContain(`:${settled.attention.turn_seq}`);

    // When a new turn happens in Herdr, settled is automatically cleared and needs_you wakes up!
    cp.ingestHerdrEvent(owner, {
      seq: 3,
      type: 'turn',
      terminal_id: termId,
      turn_seq: (settled.attention.turn_seq ?? 1) + 1,
      osc_state: 'blocked',
    });
    expect(cp.projectRun(cp.store.runs.get(run.ref)!).attention?.needs_you).toBe(true);
    expect(cp.projectRun(cp.store.runs.get(run.ref)!).attention?.settled_at).toBeUndefined();

    // Snooze for 30 minutes -> suppresses needs_you and sets `snoozed=<ms>` label on Herdr terminal
    const snoozed = await cp.snoozeTriageTarget(owner, 'run', run.ref, { minutes: 30 });
    expect(snoozed.attention.needs_you).toBe(false);
    expect(cp.herdrCore.getTerminal(termId)!.labels.snoozed).toBeDefined();

    // Simulate snooze expiration -> tick() wakes it and emits attention.woke
    cp.store.triageStates.get(`run:${run.ref}`)!.snoozed_until = new Date(Date.now() - 1000).toISOString();
    await cp.tick(owner);
    expect(cp.eventsSince(owner, 0).some((e) => e.event_type === 'attention.woke' && e.aggregate_ref === run.ref)).toBe(
      true,
    );
  });

  test('T3.2 Outbox CommandReceipt prevents duplicate budget deduction and retires interrupted effects to unknown', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const beforeBudget = cp.getTeam(owner, 'team_daily_steward').usage.budget_used;

    const first = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Outbox idempotent run' },
      'outbox_idem_1',
    );
    expect(cp.getTeam(owner, 'team_daily_steward').usage.budget_used).toBe(beforeBudget + 1);

    // Replay with same key does not deduct budget again
    const replay = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Outbox idempotent run' },
      'outbox_idem_1',
    );
    expect(replay.replayed).toBe(true);
    expect(replay.run.ref).toBe(first.run.ref);
    expect(cp.getTeam(owner, 'team_daily_steward').usage.budget_used).toBe(beforeBudget + 1);

    // Pause outbox worker to simulate process crash mid-effect -> run lands in unknown (never auto-retried)
    await cp.stopRun(owner, first.run.ref);
    cp.outbox.pauseWorker = true;
    const { run: interruptedRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Interrupted outbox run', runtime_ref: 'rt_herdr_core' },
      'outbox_idem_2',
    );
    expect(interruptedRun.status).toBe('unknown');
    cp.outbox.pauseWorker = false;

    const retired = cp.outbox.retireInterruptedEffects();
    expect(retired.length).toBeGreaterThanOrEqual(1);
    expect(retired[0].status).toBe('unknown');

    // Conflicting payload on same steer idempotency key throws 409 idempotency_conflict
    const { run: activeRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      { brief: 'Active run for steer receipt' },
      'outbox_idem_3',
    );
    await cp.steerRun(owner, activeRun.ref, { message: 'First instruction' }, 'steer_rcpt_1');
    expect(
      await asyncCode(() =>
        cp.steerRun(owner, activeRun.ref, { message: 'Different instruction' }, 'steer_rcpt_1'),
      ),
    ).toBe('idempotency_conflict');
  });

  test('Triage HTTP routes (/v1/triage/:kind/:ref/settle and /snooze)', async () => {
    const server = createServer(createSeededControlPlane(undefined, owner), 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch('http://localhost:' + server.port + path, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });
    try {
      const settleRes = await call('/v1/triage/pane/pane_pa_research_03/settle', {
        method: 'POST',
        body: JSON.stringify({ settled: true }),
      });
      expect(settleRes.status).toBe(200);
      const settleJson = (await settleRes.json()) as { attention: { needs_you: boolean } };
      expect(settleJson.attention.needs_you).toBe(false);

      const snoozeRes = await call('/v1/triage/pane/pane_pa_research_03/snooze', {
        method: 'POST',
        body: JSON.stringify({ minutes: 15 }),
      });
      expect(snoozeRes.status).toBe(200);
      const snoozeJson = (await snoozeRes.json()) as { attention: { snoozed_until: string } };
      expect(snoozeJson.attention.snoozed_until).toBeDefined();
    } finally {
      server.stop();
    }
  });
});
