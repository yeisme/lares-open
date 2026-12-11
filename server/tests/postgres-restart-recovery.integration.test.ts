import { expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createAssistantDb } from '../src/db/client.js';
import { ASSISTANT_SCHEMA_CHECKSUM, ASSISTANT_SCHEMA_VERSION } from '../src/db/migrate.js';
import { RuntimeRepository } from '../src/db/runtime-repository.js';
import { PostgresStore } from '../src/persistence.js';

const databaseUrl = process.env.PA_TEST_DATABASE_URL;
const pgTest = databaseUrl ? test : test.skip;

pgTest('PostgreSQL restart hydrates durable runs, owner event sequences, and fences uncertain claims', async () => {
  const { client, db } = createAssistantDb(databaseUrl);
  try {
    const owner = `restart-${crypto.randomUUID()}`;
    const other = `${owner}-other`;
    const repository = new RuntimeRepository(db);
    const key = `${owner}-idempotency`;
    await repository.admitRun({
      runRef: `${owner}-run`, ownerRef: owner, correlationRef: `${owner}-goal`,
      data: { goal_ref: `${owner}-goal`, idempotency_key: key, role: 'lead', brief: 'durable brief' },
      queue: { queueItemId: `${owner}-run`, itemKind: 'run', dedupeKey: key, payload: { goal_ref: `${owner}-goal`, idempotency_key: key, brief: 'durable brief' } },
    });
    await repository.appendEvent({ eventId: `${other}-event`, ownerRef: other, eventType: 'run.created', aggregateType: 'run', aggregateRef: `${other}-run` });
    await repository.appendEvent({ eventId: `${owner}-event`, ownerRef: owner, eventType: 'run.created', aggregateType: 'run', aggregateRef: `${owner}-run` });
    const reopened = await PostgresStore.open(db, owner);
    const recovered = reopened.runs.get(`${owner}-run`);
    expect(recovered).toMatchObject({ owner_ref: owner, goal_ref: `${owner}-goal`, status: 'accepted', queue_state: 'queued', idempotency_key: key, summary: 'durable brief' });
    expect(reopened.idempotency.get(key)).toBe(`${owner}-run`);
    const ownerEvent = await repository.appendEvent({ eventId: `${owner}-event-2`, ownerRef: owner, eventType: 'run.queued', aggregateType: 'run', aggregateRef: `${owner}-run` });
    const otherEvent = await repository.appendEvent({ eventId: `${other}-event-2`, ownerRef: other, eventType: 'run.queued', aggregateType: 'run', aggregateRef: `${other}-run` });
    expect(ownerEvent.eventSeq).toBe(2);
    expect(otherEvent.eventSeq).toBe(2);
    const claim = await repository.claimQueueItem({ queueItemId: `${owner}-run`, ownerRef: owner, workerRef: 'worker-a', leaseToken: 'lease-a', leaseMs: 1_000 });
    expect(claim?.leaseToken).toBe('lease-a');
    expect(await repository.claimQueueItem({ queueItemId: `${owner}-run`, ownerRef: owner, workerRef: 'worker-b', leaseToken: 'lease-b' })).toBeUndefined();
    const migrations = await db.execute(sql`SELECT version, checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_SCHEMA_VERSION}`);
    // SAFETY: postgres-js returns rows for this fixed migration-ledger SELECT; values are compared only after narrowing known columns.
    const migration = (migrations as unknown as Array<{ version?: string; checksum?: string }>)[0];
    expect(migration).toEqual({ version: ASSISTANT_SCHEMA_VERSION, checksum: ASSISTANT_SCHEMA_CHECKSUM });
  } finally {
    await client.end({ timeout: 1 });
  }
});
