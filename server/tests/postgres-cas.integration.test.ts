import { expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { createAssistantDb } from '../src/db/client.js';
import { RuntimeRepository } from '../src/db/runtime-repository.js';
import { assistantEvents, assistantOutboxEffects, assistantQueueItems, assistantRuns } from '../src/db/schema.js';

// Explicit disposable test database only; ordinary test runs never use DATABASE_URL.
const databaseUrl = process.env.PA_TEST_DATABASE_URL;
const pgTest = databaseUrl ? test : test.skip;

pgTest('PostgreSQL projection CAS advances 0 to 1 to 2 and rejects stale or missing versions', async () => {
  const { client, db } = createAssistantDb(databaseUrl);
  try {
    const repository = new RuntimeRepository(db);
    const ownerRef = `cas-${crypto.randomUUID()}`;
    const projection = { projectionRef: ownerRef, ownerRef, projectionName: 'runtime' };
    expect(await repository.advanceProjectionVersion({ ...projection, expectedVersion: 1 })).toBeUndefined();
    expect((await repository.advanceProjectionVersion({ ...projection, expectedVersion: 0, lastEventId: 'first' }))?.version).toBe(1);
    expect((await repository.advanceProjectionVersion({ ...projection, expectedVersion: 1, lastEventId: 'second', state: { value: 2 } }))?.version).toBe(2);
    expect(await repository.advanceProjectionVersion({ ...projection, expectedVersion: 1 })).toBeUndefined();
    expect(await repository.getProjectionVersion(ownerRef, 'runtime')).toMatchObject({ version: 2, lastEventId: 'second', state: { value: 2 } });
  } finally {
    await client.end({ timeout: 1 });
  }
});

pgTest('PostgreSQL restart recovery requeues safe effects and retires uncertain effects', async () => {
  const { client, db } = createAssistantDb(databaseUrl);
  try {
    const repository = new RuntimeRepository(db);
    const ownerRef = `recover-${crypto.randomUUID()}`;
    await repository.admitOutboxEffect({ effectId: `${ownerRef}-safe`, ownerRef, effectKind: 'notify', retryPolicy: { mode: 'safe_retry' } });
    await repository.admitOutboxEffect({ effectId: `${ownerRef}-unknown`, ownerRef, effectKind: 'hermes_create_run', retryPolicy: { mode: 'uncertain_no_replay' } });
    expect(await repository.leaseOutbox({ effectId: `${ownerRef}-safe`, ownerRef, workerRef: 'worker', leaseToken: 'safe-lease' })).toBeTruthy();
    expect(await repository.leaseOutbox({ effectId: `${ownerRef}-unknown`, ownerRef, workerRef: 'worker', leaseToken: 'unknown-lease' })).toBeTruthy();
    expect(await repository.recoverOutbox(ownerRef)).toEqual({ safeRetry: [], unknown: [] });
    const expired = new Date(Date.now() - 60_000);
    await db.update(assistantOutboxEffects).set({ leaseUntil: expired }).where(eq(assistantOutboxEffects.ownerRef, ownerRef));
    const recovered = await repository.recoverOutbox(ownerRef);
    expect(recovered.safeRetry).toEqual([`${ownerRef}-safe`]);
    expect(recovered.unknown).toEqual([`${ownerRef}-unknown`]);
    expect(await repository.settleOutbox(`${ownerRef}-safe`, 'safe-lease', { status: 'completed' })).toBe(false);
    expect(await repository.settleOutbox(`${ownerRef}-unknown`, 'unknown-lease', { status: 'completed' })).toBe(false);
    expect(await repository.recoverOutbox(ownerRef)).toEqual({ safeRetry: [], unknown: [] });
    expect(await repository.leaseOutbox({ effectId: `${ownerRef}-safe`, ownerRef, retryMode: 'safe_retry', workerRef: 'worker-2', leaseToken: 'safe-lease-2' })).toBeTruthy();
    expect(await repository.leaseOutbox({ effectId: `${ownerRef}-unknown`, ownerRef, retryMode: 'uncertain_no_replay', workerRef: 'worker-2', leaseToken: 'unknown-lease-2' })).toBeUndefined();
  } finally {
    await client.end({ timeout: 1 });
  }
});

pgTest('PostgreSQL late projection conflict rolls back effect queue run and event, then valid CAS commits', async () => {
  const { client, db } = createAssistantDb(databaseUrl);
  try {
    const repository = new RuntimeRepository(db);
    const ref = `settle-${crypto.randomUUID()}`;
    await repository.admitRun({ runRef: ref, ownerRef: ref, queue: { queueItemId: ref, itemKind: 'run' } });
    const claim = await repository.claimQueueItem({ queueItemId: ref, ownerRef: ref, workerRef: 'test-worker', leaseToken: 'queue-lease' });
    expect(claim?.queueItemId).toBe(ref);
    await repository.admitOutboxEffect({ effectId: ref, ownerRef: ref, runRef: ref, effectKind: 'hermes_create_run' });
    expect(await repository.leaseOutbox({ effectId: ref, ownerRef: ref, workerRef: 'test-worker', leaseToken: 'effect-lease' })).toBeTruthy();
    const projection = { projectionRef: ref, ownerRef: ref, projectionName: 'runtime' };
    await repository.advanceProjectionVersion({ ...projection, expectedVersion: 0 });
    const settlement = {
      effect: { effectId: ref, leaseToken: 'effect-lease', settlement: { status: 'completed' as const } },
      queue: { queueItemId: ref, leaseToken: 'queue-lease', status: 'completed' },
      run: { runRef: ref, leaseToken: 'queue-lease', status: 'completed' },
      event: { eventId: ref, ownerRef: ref, eventType: 'run.settled', aggregateType: 'run', aggregateRef: ref },
    };
    expect(await repository.settleExecution({ ...settlement, projection: { ...projection, expectedVersion: 0 } })).toBe(false);
    expect((await db.select().from(assistantRuns).where(eq(assistantRuns.runRef, ref)))[0]?.status).toBe('admitted');
    expect((await db.select().from(assistantQueueItems).where(eq(assistantQueueItems.queueItemId, ref)))[0]).toMatchObject({ status: 'claimed', leaseToken: 'queue-lease' });
    expect((await db.select().from(assistantOutboxEffects).where(eq(assistantOutboxEffects.effectId, ref)))[0]).toMatchObject({ status: 'claimed', leaseToken: 'effect-lease' });
    expect(await db.select().from(assistantEvents).where(eq(assistantEvents.eventId, ref))).toHaveLength(0);
    expect(await repository.settleExecution({ ...settlement, run: { ...settlement.run, leaseToken: 'stolen' }, projection: { ...projection, expectedVersion: 1 } })).toBe(false);
    expect(await repository.settleExecution({ ...settlement, projection: { ...projection, expectedVersion: 1 } })).toBe(true);
    expect(await repository.getProjectionVersion(ref, 'runtime')).toMatchObject({ version: 2, lastEventId: ref });
    expect((await db.select().from(assistantRuns).where(eq(assistantRuns.runRef, ref)))[0]?.status).toBe('completed');
    expect(await db.select().from(assistantEvents).where(eq(assistantEvents.eventId, ref))).toHaveLength(1);
  } finally {
    await client.end({ timeout: 1 });
  }
});
