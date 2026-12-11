import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { ControlPlane } from '../src/core.js';
import { createPgliteAssistantDb, type AssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { PostgresStore } from '../src/persistence.js';
import { FakeHerdrCoreClient } from '../src/runtime/herdr-core.js';
import { RunEventSpine, type RecordResult } from '../src/spine/run-events.js';

const owner = 'yeisme';

function seedPaneAndRun(store: PostgresStore, runRef: string, terminalId: string, paneRef: string) {
  const now = '2026-11-27T10:00:00.000Z';
  store.runs.set(runRef, {
    ref: runRef,
    owner_ref: owner,
    goal_ref: 'goal_spine_01',
    role: 'lead',
    status: 'running',
    queue_state: 'claimed',
    queue_priority: 40,
    trigger: 'test',
    idempotency_key: `idem_${runRef}`,
    revision: 1,
    runtime_ref: 'rt_herdr_core',
    herdr_terminal_id: terminalId,
    created_at: now,
    updated_at: now,
  });
  store.herdrPanes.set(paneRef, {
    pane_ref: paneRef,
    owner_ref: owner,
    workspace_ref: 'ws_spine_test',
    agent_ref: 'pa-agent',
    agent_session_ref: `sess_${paneRef}`,
    state: 'working',
    state_seq: 2,
    source: 'herdr_core',
    resume_capability: 'available',
    events_lost: false,
    terminal_id: terminalId,
    turn_seq: 1,
    labels: { pa_run: runRef },
    observability_state: 'connected',
    last_seen_at: now,
  });
}

describe('RunEventSpine & Herdr events_lost durable recovery', () => {
  test('gap open -> settle -> restart/re-attach preserves open gap and events_lost without duplication, then closes cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-spine-restart-'));
    const dbDir = join(dir, 'pg');
    const runRef = 'run_spine_gap_01';
    const terminalId = 't_spine_01';
    const paneRef = `pane_hc_${terminalId}`;

    try {
      // Session 1: trigger events_lost via seq jump -> opens observability.gap -> settle + flush
      const pg1 = await createPgliteAssistantDb(dbDir);
      const store1 = await PostgresStore.open(pg1.db, owner);
      seedPaneAndRun(store1, runRef, terminalId, paneRef);
      const cp1 = new ControlPlane(store1, undefined, new FakeHerdrCoreClient(), store1.runtimeRepository);
      await cp1.runEvents.attach(pg1.db, owner);

      const gapIngest = cp1.ingestHerdrEvent(owner, {
        seq: 9,
        type: 'status',
        terminal_id: terminalId,
        osc_state: 'working',
      });
      expect(gapIngest.pane.state).toBe('events_lost');
      expect(gapIngest.pane.events_lost).toBe(true);
      expect(gapIngest.event.event_type).toBe('herdr.events_lost');

      const gapsBeforeRestart = cp1.runEvents.openGaps(owner, runRef);
      expect(gapsBeforeRestart).toHaveLength(1);
      const originalGap = gapsBeforeRestart[0]!;

      await cp1.runEvents.settle();
      expect(cp1.runEvents.isEventPersisted(owner, originalGap.dedupe_key)).toBe(true);
      await store1.flushPersistence();
      cp1.dispose();
      await pg1.close();

      // Session 2: restart & re-attach -> open gap + events_lost preserved with zero duplicates
      const pg2 = await createPgliteAssistantDb(dbDir);
      const store2 = await PostgresStore.open(pg2.db, owner);
      const cp2 = new ControlPlane(store2, undefined, new FakeHerdrCoreClient(), store2.runtimeRepository);
      await cp2.runEvents.attach(pg2.db, owner);
      const createdOnRehydrate = cp2.runEvents.rehydrateHerdrGaps(
        owner,
        cp2.store.herdrPanes.values(),
        cp2.store.runs.values(),
      );
      expect(createdOnRehydrate).toHaveLength(0);
      await cp2.runEvents.settle();

      const restoredPane = cp2.store.herdrPanes.get(paneRef)!;
      expect(restoredPane.events_lost).toBe(true);
      expect(restoredPane.state).toBe('events_lost');

      const gapsAfterRestart = cp2.runEvents.openGaps(owner, runRef);
      expect(gapsAfterRestart).toHaveLength(1);
      expect(gapsAfterRestart[0]!.event_ref).toBe(originalGap.event_ref);
      expect(gapsAfterRestart[0]!.dedupe_key).toBe(originalGap.dedupe_key);

      // Calling gap() or ingesting another missed event after restart must NOT create a duplicate open gap
      const dupGap = cp2.runEvents.gap(owner, runRef, 'herdr.events_lost', '2026-11-27T10:05:00.000Z');
      expect(dupGap.event_ref).toBe(originalGap.event_ref);
      cp2.ingestHerdrEvent(owner, { seq: 15, type: 'missed', terminal_id: terminalId });
      expect(cp2.runEvents.openGaps(owner, runRef)).toHaveLength(1);

      // Verify only 1 observability.gap row exists in DB
      await cp2.runEvents.settle();
      const dbGaps = (await pg2.db.execute(
        sql`SELECT event_ref FROM assistant_run_events WHERE owner_ref = ${owner} AND run_ref = ${runRef} AND kind = 'observability.gap'`,
      )) as unknown as Array<{ event_ref: string }>;
      expect(dbGaps).toHaveLength(1);

      // Recovery on monotonic seq 16 closes the gap and clears events_lost
      const recovered = cp2.ingestHerdrEvent(owner, {
        seq: 16,
        type: 'status',
        terminal_id: terminalId,
        osc_state: 'working',
      });
      expect(recovered.pane.events_lost).toBe(false);
      expect(cp2.runEvents.openGaps(owner, runRef)).toHaveLength(0);

      await cp2.runEvents.settle();
      await store2.flushPersistence();
      cp2.dispose();
      await pg2.close();

      // Session 3: restart after recovery -> gap stays closed and is not re-opened
      const pg3 = await createPgliteAssistantDb(dbDir);
      const store3 = await PostgresStore.open(pg3.db, owner);
      const cp3 = new ControlPlane(store3, undefined, new FakeHerdrCoreClient(), store3.runtimeRepository);
      await cp3.runEvents.attach(pg3.db, owner);
      expect(cp3.runEvents.rehydrateHerdrGaps(owner, cp3.store.herdrPanes.values(), cp3.store.runs.values())).toHaveLength(0);
      expect(cp3.runEvents.openGaps(owner, runRef)).toHaveLength(0);
      expect(cp3.store.herdrPanes.get(paneRef)!.events_lost).toBe(false);
      cp3.dispose();
      await pg3.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('restart reconciles asymmetric crash state between assistant_run_events and assistant_state without duplicate gaps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-spine-asym-'));
    const dbDir = join(dir, 'pg');
    const runA = 'run_asym_spine_only';
    const runB = 'run_asym_state_only';

    try {
      // Session 1:
      // - runA has a durable open observability.gap in assistant_run_events, while assistant_state still has events_lost=false
      // - runB has events_lost=true in assistant_state, while assistant_run_events has no gap row yet
      const pg1 = await createPgliteAssistantDb(dbDir);
      const store1 = await PostgresStore.open(pg1.db, owner);
      seedPaneAndRun(store1, runA, 't_asym_a', 'pane_asym_a');
      seedPaneAndRun(store1, runB, 't_asym_b', 'pane_asym_b');
      const paneB = store1.herdrPanes.get('pane_asym_b')!;
      paneB.events_lost = true;
      paneB.state = 'events_lost';
      paneB.observability_state = 'events_lost';
      await store1.flushPersistence();

      const spine1 = new RunEventSpine();
      await spine1.attach(pg1.db, owner);
      spine1.gap(owner, runA, 'herdr.events_lost', '2026-11-27T10:01:00.000Z');
      await spine1.settle();
      await pg1.close();

      // Session 2: open PostgresStore + attach RunEventSpine + rehydrateHerdrGaps
      const pg2 = await createPgliteAssistantDb(dbDir);
      const store2 = await PostgresStore.open(pg2.db, owner);
      // PostgresStore.open reconciled pane_asym_a from durable open observability.gap
      expect(store2.herdrPanes.get('pane_asym_a')!.events_lost).toBe(true);
      expect(store2.herdrPanes.get('pane_asym_a')!.state).toBe('events_lost');

      const spine2 = new RunEventSpine();
      await spine2.attach(pg2.db, owner);
      const created = spine2.rehydrateHerdrGaps(owner, store2.herdrPanes.values(), store2.runs.values());
      // Only runB needed a gap created; runA already had its durable open gap
      expect(created).toHaveLength(1);
      expect(created[0]!.run_id).toBe(runB);
      expect(spine2.openGaps(owner, runA)).toHaveLength(1);
      expect(spine2.openGaps(owner, runB)).toHaveLength(1);

      await spine2.settle();
      // Second rehydrate pass must be a no-op
      expect(spine2.rehydrateHerdrGaps(owner, store2.herdrPanes.values(), store2.runs.values())).toHaveLength(0);
      await pg2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('persistence failure injection in persist() and putBlob() surfaces via settle() and never claims persisted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-spine-fail-'));
    const dbDir = join(dir, 'pg');

    try {
      const pg = await createPgliteAssistantDb(dbDir);
      await migrateAssistantDb(pg.db);
      const spine = new RunEventSpine();
      await spine.attach(pg.db, owner);

      // Inject DB insert failure
      let failWrites = true;
      const realInsert = pg.db.insert.bind(pg.db);
      const failingDb = new Proxy(pg.db, {
        get(target, prop, receiver) {
          if (prop === 'insert' && failWrites) {
            return () => ({
              values: () => ({
                onConflictDoUpdate: () => Promise.reject(new Error('injected_event_write_failure')),
                onConflictDoNothing: () => Promise.reject(new Error('injected_blob_write_failure')),
              }),
            });
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as AssistantDb;

      // Re-attach with failingDb proxy (select/execute still work on real PGlite)
      await spine.attach(failingDb, owner);

      const rec = spine.record(owner, {
        run_id: 'run_fail_01',
        kind: 'observability.gap',
        source: 'native',
        status: 'unknown',
        source_call_id: 'gap:fail',
        gap: { reason: 'herdr.events_lost', from: '2026-11-27T10:10:00.000Z' },
        body: { detail: 'socket dropped' },
      }) as RecordResult;

      // Wait a microtask before settle() to verify no unhandled rejection occurs
      await Promise.resolve();

      await expect(spine.settle()).rejects.toThrow(/RunEventSpine persistence failed/);

      // Explicit error state is recorded and failed writes are NOT marked persisted
      const errors = spine.persistenceErrors();
      expect(errors.length).toBe(2); // 1 blob write + 1 event write
      expect(errors.some((e) => e.kind === 'blob' && e.error.message.includes('injected_blob_write_failure'))).toBe(true);
      expect(errors.some((e) => e.kind === 'event' && e.error.message.includes('injected_event_write_failure'))).toBe(true);
      expect(spine.lastPersistenceError).toBeDefined();
      expect(spine.isEventPersisted(owner, rec.event.dedupe_key)).toBe(false);
      expect(spine.isBlobPersisted(rec.event.evidence_ref!)).toBe(false);

      // Independent putBlob() failure injection also surfaces via settle()
      const blobRef = spine.putBlob(owner, 'run_fail_02', { note: 'standalone blob' });
      await expect(spine.settle()).rejects.toThrow(/injected_blob_write_failure/);
      expect(spine.isBlobPersisted(blobRef)).toBe(false);

      // Once DB recovers, retrying putBlob() succeeds and marks persisted
      failWrites = false;
      void realInsert;
      spine.putBlob(owner, 'run_fail_02', { note: 'standalone blob' });
      await spine.settle();
      expect(spine.isBlobPersisted(blobRef)).toBe(true);

      await pg.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
