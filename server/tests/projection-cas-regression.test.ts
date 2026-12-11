import { expect, test } from 'bun:test';
import type { SQL } from 'drizzle-orm';
import { TransactionRollbackError } from 'drizzle-orm/errors';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { AssistantDb } from '../src/db/client.js';
import { RuntimeRepository, type ProjectionVersion } from '../src/db/runtime-repository.js';

// Scripted SQL-capture fake only: no PostgreSQL execution, constraint checking, or rollback emulation.
class CapturingExecutor {
  readonly queries: Array<{ sql: string; params: unknown[]; executor: 'db' | 'tx' }> = [];
  rollbackCalled = false;
  transactionCalls = 0;

  constructor(private readonly results: unknown[]) {}

  private async capture(query: SQL, executor: 'db' | 'tx'): Promise<unknown> {
    const rendered = new PgDialect().sqlToQuery(query);
    this.queries.push({ sql: rendered.sql.replace(/\s+/g, ' ').trim(), params: rendered.params, executor });
    if (this.results.length === 0) throw new Error('Unexpected SQL execution');
    return this.results.shift();
  }

  async execute(query: SQL): Promise<unknown> {
    return this.capture(query, 'db');
  }

  async transaction<T>(callback: (tx: {
    execute: (query: SQL) => Promise<unknown>;
    rollback: () => never;
  }) => Promise<T>): Promise<T> {
    this.transactionCalls += 1;
    return callback({
      execute: (query) => this.capture(query, 'tx'),
      rollback: () => {
        this.rollbackCalled = true;
        throw new TransactionRollbackError();
      },
    });
  }

  repository(): RuntimeRepository {
    return new RuntimeRepository(this as unknown as AssistantDb);
  }
}

const input = {
  projectionRef: 'projection-1', ownerRef: 'owner-1', projectionName: 'runtime',
  lastEventId: 'event-1', state: { status: 'ok' },
};
const projection = (version: number): ProjectionVersion => ({ ...input, version });

function expectUpdate(query: CapturingExecutor['queries'][number], expectedVersion: number) {
  expect(query.sql.startsWith('UPDATE assistant_projection_versions SET version = version + 1,')).toBe(true);
  expect(query.sql).toContain('updated_at = now()');
  expect(query.sql).toContain('WHERE owner_ref = $3 AND projection_name = $4 AND version = $5 RETURNING');
  expect(query.sql).not.toContain('INSERT');
  expect(query.params).toEqual(['event-1', JSON.stringify(input.state), 'owner-1', 'runtime', expectedVersion]);
}

test('expected zero inserts version one with conflict-do-nothing and returning', async () => {
  const fake = new CapturingExecutor([[projection(1)]]);
  expect(await fake.repository().advanceProjectionVersion({ ...input, expectedVersion: 0 })).toEqual(projection(1));
  expect(fake.queries).toHaveLength(1);
  const query = fake.queries[0];
  expect(query.sql.startsWith('INSERT INTO assistant_projection_versions')).toBe(true);
  expect(query.sql).toContain('VALUES ($1, $2, $3, 1, $4, $5::jsonb)');
  expect(query.sql).toContain('ON CONFLICT (owner_ref, projection_name) DO NOTHING RETURNING');
  expect(query.sql).not.toContain('DO UPDATE');
  expect(query.params).toEqual(['projection-1', 'owner-1', 'runtime', 'event-1', JSON.stringify(input.state)]);
  expect(query.executor).toBe('db');
});

for (const expectedVersion of [1, 2]) {
  test(`expected version ${expectedVersion} uses a constrained UPDATE RETURNING`, async () => {
    const fake = new CapturingExecutor([[projection(expectedVersion + 1)]]);
    expect(await fake.repository().advanceProjectionVersion({ ...input, expectedVersion })).toEqual(projection(expectedVersion + 1));
    expect(fake.queries).toHaveLength(1);
    expectUpdate(fake.queries[0], expectedVersion);
  });
}

for (const expectedVersion of [0, 2]) {
  test(`empty CAS result at expected ${expectedVersion} returns undefined without retry or insertion fallback`, async () => {
    const fake = new CapturingExecutor([[]]);
    expect(await fake.repository().advanceProjectionVersion({ ...input, expectedVersion })).toBeUndefined();
    expect(fake.queries).toHaveLength(1);
    if (expectedVersion > 0) expectUpdate(fake.queries[0], expectedVersion);
  });

  test(`settleExecution invokes rollback on empty CAS result at expected ${expectedVersion}`, async () => {
    // Prior effect, queue, run, and event results are scripted successes, not persisted state.
    const fake = new CapturingExecutor([{ count: 1 }, { count: 1 }]);
    expect(await fake.repository().settleExecution({
      effect: { effectId: 'effect-1', leaseToken: 'lease-1', settlement: { status: 'completed' } },
      queue: { queueItemId: 'queue-1', leaseToken: 'lease-1', status: 'completed' },
      run: { runRef: 'run-1', status: 'completed' },
      event: { eventId: 'event-1', ownerRef: 'owner-1', eventType: 'run.settled', aggregateType: 'run', aggregateRef: 'run-1' },
      projection: { ...input, expectedVersion },
    })).toBe(false);
    expect(fake.rollbackCalled).toBe(true);
    expect(fake.transactionCalls).toBe(1);
    expect(fake.queries).toHaveLength(2);
    expect(fake.queries.every((query) => query.executor === 'tx')).toBe(true);
    expect(fake.queries.some((query) => query.sql.includes('UPDATE assistant_runs'))).toBe(false);
  });
}

for (const expectedVersion of [undefined, 1, 2]) {
  test(`settleExecution uses transaction CAS with expected ${expectedVersion ?? 'default zero'} and event fallback`, async () => {
    const fake = new CapturingExecutor([[{ eventSeq: 1 }], [{ eventId: 'event-1' }], [projection((expectedVersion ?? 0) + 1)]]);
    expect(await fake.repository().settleExecution({
      event: { eventId: 'event-1', ownerRef: 'owner-1', eventType: 'run.settled', aggregateType: 'run', aggregateRef: 'run-1' },
      projection: { ...input, lastEventId: undefined, expectedVersion },
    })).toBe(true);
    expect(fake.rollbackCalled).toBe(false);
    expect(fake.transactionCalls).toBe(1);
    expect(fake.queries).toHaveLength(3);
    expect(fake.queries.every((query) => query.executor === 'tx')).toBe(true);
    expect(fake.queries[0].sql).toContain('INSERT INTO assistant_event_sequences');
    if (expectedVersion) {
      expectUpdate(fake.queries[2], expectedVersion);
    } else {
      expect(fake.queries[2].sql).toContain('ON CONFLICT (owner_ref, projection_name) DO UPDATE');
      expect(fake.queries[2].params).toContain('event-1');
    }
  });
}
