import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { ApplicationDispatcher } from '../src/application/dispatcher.js';
import { uncertainResult } from '../src/application/recovery.js';
import {
  InMemoryGoalEvidencePort, InMemoryReceiptRepository, InMemoryReconcileEvidenceRepository,
  InMemoryRunAuditPort, InMemoryRunRepository, ReceiptGate,
} from '../src/run-kernel/index.js';
import type { AcceptanceRunner, WorktreeLeasePort } from '../src/run-kernel/ports.js';

/**
 * Control-plane 5.4 integration: submit -> event -> receipt, and
 * submit -> unknown -> reconcile -> final canonical result.
 *
 * This wires the canonical application layer to the run kernel rather than
 * testing either in isolation: the dispatcher admits and admits-once, the
 * kernel owns Run lifecycle, and only a control-plane receipt may settle a Run.
 * A Run never completes a Goal, and an unknown Run is only ever reconciled.
 */

const owner = { owner_ref: 'owner-int', actor_ref: 'actor-int', source_kind: 'http' as const, client_ref: 'test', request_ref: 'req-int' };
const acceptance = { command: 'bun test acceptance', argv: ['bun', '-e', 'process.exit(0)'] };

async function dbFixture() {
  const instance = await createPgliteAssistantDb('memory://');
  await migrateAssistantDb(instance.db);
  return instance;
}

function kernelFixture(exitCode = 0, runRef = 'run-int') {
  const runs = new InMemoryRunRepository();
  const receipts = new InMemoryReceiptRepository();
  const evidence = new InMemoryReconcileEvidenceRepository();
  const audit = new InMemoryRunAuditPort();
  const goals = new InMemoryGoalEvidencePort();
  const leases: WorktreeLeasePort = {
    read: async () => ({ worktree_ref: 'wt-int', owner_ref: owner.owner_ref, local_dir: '/tmp/lares-int', revision: 1, lease_status: 'active', active_writer_run_ref: runRef }),
  };
  const runner: AcceptanceRunner = { run: async () => ({ exit_code: exitCode, duration_ms: 2 }) };
  const gate = new ReceiptGate({ runs, receipts, evidence, audit, leases, runner });
  return { runs, receipts, evidence, goals, gate };
}

describe('canonical submit -> event -> receipt', () => {
  test('a dispatched write emits one event and one outbox row, then settles only via a receipt', async () => {
    const instance = await dbFixture();
    const kernel = kernelFixture(0);
    try {
      const dispatcher = new ApplicationDispatcher({
        db: instance.db,
        handlers: {
          'social.memory.admit': async () => {
            await kernel.runs.admit({ owner_ref: owner.owner_ref, run_ref: 'run-int', command_ref: 'cmd-int', payload_digest: 'sha256:int' });
            await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-int', expected_revision: 0, event: { event_ref: 'e-queued', to: 'queued' } });
            await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-int', expected_revision: 1, event: { event_ref: 'e-running', to: 'running' } });
            return {
              status: 'running', outcome: 'accepted',
              resource: { kind: 'run', ref: 'run-int', revision: 2 },
              event: { event_type: 'memory.admitted', aggregate_type: 'memory', aggregate_ref: 'memory-int', revision: 1 },
              outbox: { effect_id: 'eff-int', run_ref: 'run-int', effect_kind: 'memory.index' },
            };
          },
        },
      });

      // submit
      const submitted = await dispatcher.dispatch({
        action: 'social.memory.admit',
        params: { space_ref: 'space-int', topic: 'topic', text: 'safe' },
        identity: owner,
        idempotency_key: 'idem-int-1',
      });
      expect(submitted.status).not.toBe('failed');
      expect((await kernel.runs.read('run-int', owner.owner_ref))?.status).toBe('running');

      // event + outbox persisted exactly once
      const events = await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_events WHERE owner_ref = ${owner.owner_ref}`);
      const outbox = await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_outbox_effects WHERE owner_ref = ${owner.owner_ref}`);
      expect(Number((events as unknown as Array<{ count: number }>)[0]?.count)).toBe(1);
      expect(Number((outbox as unknown as Array<{ count: number }>)[0]?.count)).toBe(1);

      // receipt settles the Run; the Goal is untouched
      const settled = await kernel.gate.verify({
        owner_ref: owner.owner_ref, run_ref: 'run-int', worktree_ref: 'wt-int', acceptance,
        claim: { command_ref: 'cmd-int', payload_digest: 'sha256:int', exit_code: 0 },
      });
      expect(settled.decision).toBe('accepted');
      expect((await kernel.runs.read('run-int', owner.owner_ref))?.status).toBe('succeeded');
      expect(await kernel.goals.read('goal-int', owner.owner_ref)).toEqual([]);

      // replaying the same submit creates nothing new
      const replay = await dispatcher.dispatch({
        action: 'social.memory.admit',
        params: { space_ref: 'space-int', topic: 'topic', text: 'safe' },
        identity: owner, idempotency_key: 'idem-int-1',
      });
      expect(replay.replayed).toBe(true);
      const eventsAfter = await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_events WHERE owner_ref = ${owner.owner_ref}`);
      expect(Number((eventsAfter as unknown as Array<{ count: number }>)[0]?.count)).toBe(1);
    } finally { await instance.close(); }
  });

  test('a rejected acceptance keeps the Run unsettled instead of reporting success', async () => {
    const instance = await dbFixture();
    // The lease must name this Run; a mismatched lease makes the gate fail
    // closed with reconcile_required instead, which is the behaviour the
    // dedicated lease tests cover.
    const kernel = kernelFixture(1, 'run-bad');
    try {
      await kernel.runs.admit({ owner_ref: owner.owner_ref, run_ref: 'run-bad', command_ref: 'cmd-bad', payload_digest: 'sha256:bad' });
      await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-bad', expected_revision: 0, event: { event_ref: 'e-q', to: 'queued' } });
      await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-bad', expected_revision: 1, event: { event_ref: 'e-r', to: 'running' } });

      const settled = await kernel.gate.verify({
        owner_ref: owner.owner_ref, run_ref: 'run-bad', worktree_ref: 'wt-int', acceptance,
        claim: { command_ref: 'cmd-bad', payload_digest: 'sha256:bad', exit_code: 1 },
      });
      expect(settled.decision).toBe('rejected');
      expect((await kernel.runs.read('run-bad', owner.owner_ref))?.status).toBe('failed');
      expect(await kernel.goals.read('goal-bad', owner.owner_ref)).toEqual([]);
    } finally { await instance.close(); }
  });
});

describe('canonical submit -> unknown -> reconcile', () => {
  test('missing evidence leaves the canonical result uncertain and only reconcile may move it', async () => {
    const kernel = kernelFixture(0);
    await kernel.runs.admit({ owner_ref: owner.owner_ref, run_ref: 'run-unk', command_ref: 'cmd-unk', payload_digest: 'sha256:unk' });
    await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-unk', expected_revision: 0, event: { event_ref: 'u-q', to: 'queued' } });
    await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-unk', expected_revision: 1, event: { event_ref: 'u-r', to: 'running' } });
    await kernel.runs.transition({ owner_ref: owner.owner_ref, run_ref: 'run-unk', expected_revision: 2, event: { event_ref: 'u-u', to: 'unknown' } });

    // canonical view of an unresolved effect
    const canonical = uncertainResult({ command_ref: 'cmd-unk', action: 'social.memory.admit' }, 'timeout');
    expect(canonical.status).toBe('unknown');
    expect(canonical.outcome).toBe('uncertain');
    expect(canonical.recovery?.kind).toBe('reconcile');

    // with no authoritative evidence the gate must stay insufficient
    const reconciled = await kernel.gate.reconcile(owner.owner_ref, 'run-unk', []);
    expect(reconciled.outcome).toBe('insufficient');
    // the Run is still unknown: unknown is never replayed, zeroed or failed
    const after = await kernel.runs.read('run-unk', owner.owner_ref);
    expect(after?.status).not.toBe('failed');
    expect(after?.status).not.toBe('succeeded');
    expect(await kernel.goals.read('goal-unk', owner.owner_ref)).toEqual([]);
  });
});
