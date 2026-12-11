import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPgliteAssistantDb, openDualModeAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { ControlPlane, createServer, HermesRunsHttpAdapter } from '../src/core.js';

describe('Dual-mode PGlite & PostgreSQL isomorphic persistence', () => {
  test('cold starts ready on embedded PGlite without external PostgreSQL or HERMES_API_KEY and survives restart', async () => {
    const prevKey = process.env.HERMES_API_KEY;
    const prevMode = process.env.HERMES_MODE;
    const prevReq = process.env.PA_REQUIRE_HERMES;
    delete process.env.HERMES_API_KEY;
    delete process.env.HERMES_MODE;
    delete process.env.PA_REQUIRE_HERMES;

    const tempDir = mkdtempSync(join(tmpdir(), 'pa-pglite-'));
    const pgDir = join(tempDir, 'pgdata');
    try {
      const opened1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: pgDir });
      expect(opened1.mode).toBe('pglite');
      const store1 = await PostgresStore.open(opened1.db, 'alice');
      const control1 = new ControlPlane(store1, new HermesRunsHttpAdapter(), undefined, store1.runtimeRepository);
      control1.runtime.persistence = 'pglite';

      const srv = createServer(control1, 0, '127.0.0.1');
      try {
        const readyRes = await fetch(`http://127.0.0.1:${srv.port}/readyz`);
        expect(readyRes.status).toBe(200);
        const readyBody = (await readyRes.json()) as {
          status: string;
          checks: {
            persistence: { mode: string; status: string };
            native_runtime: { status: string; runtime_ref: string };
            hermes?: unknown;
            performance?: { status: string };
          };
        };
        expect(readyBody.status).toBe(readyBody.checks.performance?.status === 'degraded' ? 'degraded' : 'ready');
        expect(readyBody.checks.persistence).toEqual({ mode: 'pglite', status: 'ready' });
        expect(readyBody.checks.native_runtime).toEqual({ status: 'ready', runtime_ref: 'rt_pa_native' });
        expect(readyBody.checks.hermes).toBeUndefined();

        const goal = control1.createGoal('alice', { title: '单机离线办公启动', success_criteria: '重启后持久化完整保留' }, 'idem_g1');
        const bot = control1.createBot('alice', { display_name: '办公主控', job: 'chief_of_staff' }, 'idem_b1').bot;
        expect(bot.runtime_ref).toBe('rt_pa_native');

        // RuntimeRepository CAS queue + outbox operations on PGlite
        await store1.runtimeRepository.admitRun({
          runRef: 'run_pglite_01',
          ownerRef: 'alice',
          status: 'admitted',
          priority: 50,
          data: { goal_ref: goal.ref, role: 'lead', runtime_ref: 'rt_pa_native' },
          queue: { queueItemId: 'run_pglite_01', itemKind: 'run', dedupeKey: 'dedupe_01' },
        });
        const claimed = await store1.runtimeRepository.claimQueueItem({
          queueItemId: 'run_pglite_01',
          ownerRef: 'alice',
          workerRef: 'worker_1',
          leaseToken: 'lease_01',
        });
        expect(claimed?.queueItemId).toBe('run_pglite_01');
        const ev = await store1.runtimeRepository.appendEvent({
          eventId: 'evt_pglite_01',
          ownerRef: 'alice',
          eventType: 'run.claimed',
          aggregateType: 'run',
          aggregateRef: 'run_pglite_01',
          data: { ok: true },
        });
        expect(ev.eventSeq).toBe(1);
      } finally {
        srv.stop();
        control1.dispose();
        await store1.flushPersistence();
        await opened1.close();
      }

      // Reopen from disk directory and verify full state + durable runs survived
      const opened2 = await createPgliteAssistantDb(pgDir);
      try {
        const store2 = await PostgresStore.open(opened2.db, 'alice');
        expect([...store2.goals.values()].some((g) => g.title === '单机离线办公启动')).toBe(true);
        expect(store2.runs.has('run_pglite_01')).toBe(true);
      } finally {
        await opened2.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      if (prevKey === undefined) delete process.env.HERMES_API_KEY; else process.env.HERMES_API_KEY = prevKey;
      if (prevMode === undefined) delete process.env.HERMES_MODE; else process.env.HERMES_MODE = prevMode;
      if (prevReq === undefined) delete process.env.PA_REQUIRE_HERMES; else process.env.PA_REQUIRE_HERMES = prevReq;
    }
  });
});
