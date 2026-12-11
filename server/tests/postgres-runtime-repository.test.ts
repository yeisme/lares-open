import { expect, test } from 'bun:test';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';
import {
  assistantEvents,
  assistantOutboxEffects,
  assistantProjectionVersions,
  assistantQueueItems,
  assistantRuns,
} from '../src/db/schema.js';
import { InMemoryRuntimeRepository, type ClaimedOutboxEffect } from '../src/db/runtime-repository.js';

const migrationSource = readFileSync(new URL('../src/db/migrate.ts', import.meta.url), 'utf8');
const repositorySource = readFileSync(new URL('../src/db/runtime-repository.ts', import.meta.url), 'utf8');

test('runtime canonical schema exposes the narrow run and lease envelopes', () => {
  expect(getTableConfig(assistantRuns).name).toBe('assistant_runs');
  const columnNames = (table: unknown) =>
    Object.values((getTableConfig(table as never).columns as unknown) as Record<string, { name: string }>).map((column) => column.name);
  const runColumns = columnNames(assistantRuns);
  expect(runColumns).toEqual(expect.arrayContaining([
    'run_ref', 'owner_ref', 'priority', 'retry_policy', 'lease_token', 'lease_until',
    'heartbeat_at', 'source', 'correlation_ref', 'data_json',
  ]));

  for (const table of [assistantQueueItems, assistantOutboxEffects]) {
    expect(columnNames(table)).toEqual(expect.arrayContaining([
      'priority', 'retry_policy', 'lease_token', 'lease_until', 'heartbeat_at', 'source', 'correlation_ref', 'data_json',
    ]));
  }
  expect(columnNames(assistantEvents)).toEqual(expect.arrayContaining(['event_seq', 'source', 'data_json']));
  expect(columnNames(assistantProjectionVersions)).toEqual(expect.arrayContaining(['source', 'correlation_ref', 'data_json']));
});

test('migration contract keeps DDL in migrate.ts and declares canonical constraints', () => {
  expect(migrationSource).toContain('CREATE TABLE IF NOT EXISTS assistant_runs');
  expect(migrationSource).toContain('CREATE SEQUENCE IF NOT EXISTS assistant_events_event_seq');
  expect(migrationSource).toContain('CREATE UNIQUE INDEX IF NOT EXISTS assistant_events_owner_seq_idx');
  expect(migrationSource).toContain('CREATE UNIQUE INDEX IF NOT EXISTS assistant_queue_items_owner_dedupe_idx');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS dedupe_key text');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 0');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS available_at timestamptz NOT NULL DEFAULT now()');
  expect(migrationSource).toContain("SELECT setval(");
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS lease_token text');
  expect(migrationSource).toContain('ADD COLUMN IF NOT EXISTS lease_until timestamptz');
  expect(repositorySource).toContain('correlation_ref, dedupe_key');
  expect(repositorySource).toContain('queue_item_id = ${input.queueItemId}');
  expect(repositorySource).toContain("status = 'claimed' AND lease_until <=");
});

test('runtime repository exposes owner-scoped durable runs and queue rows for restart hydration', async () => {
  const source = repositorySource;
  expect(source).toContain('async listRuns(ownerRef: string)');
  expect(source).toContain('async listQueueItems(ownerRef: string)');
  expect(source).toContain('FROM assistant_runs');
  expect(source).toContain('FROM assistant_queue_items');
  expect(source).toContain('async recoverOutbox(ownerRef: string)');
  expect(source).toContain("process_restart_uncertain");
  expect(source).toContain('WHERE owner_ref = ${ownerRef}');
});

test('memory runtime fake remains usable without DATABASE_URL', async () => {
  const repository = new InMemoryRuntimeRepository();
  const run = await repository.admitRun({ runRef: 'run-1', ownerRef: 'owner-1', data: { input: 'ok' } });
  expect(run.status).toBe('admitted');
  const event = await repository.appendEvent({
    eventId: 'event-1', ownerRef: 'owner-1', eventType: 'run.admitted', aggregateType: 'run', aggregateRef: run.runRef,
  });
  expect(event.eventSeq).toBe(1);
  const projection = await repository.advanceProjectionVersion({
    projectionRef: 'projection-1', ownerRef: 'owner-1', projectionName: 'runtime', expectedVersion: 0,
  });
  expect(projection?.version).toBe(1);
});

test('queue claims target the requested item and reclaim an expired lease with a new token', async () => {
  const repository = new InMemoryRuntimeRepository();
  await repository.admitRun({
    runRef: 'run-queue', ownerRef: 'owner-1', data: {},
    queue: { queueItemId: 'queue-1', itemKind: 'first' },
  });
  await repository.admitRun({
    runRef: 'run-queue-2', ownerRef: 'owner-1', data: {},
    queue: { queueItemId: 'queue-2', itemKind: 'second' },
  });
  const now = new Date();
  const firstClaim = await repository.claimQueueItem({
    queueItemId: 'queue-2', workerRef: 'worker-1', leaseToken: 'token-1', now,
  });
  expect(firstClaim?.queueItemId).toBe('queue-2');
  expect(repository.queue.find((item) => item.queueItemId === 'queue-1')?.status).toBe('queued');

  const reclaimed = await repository.claimQueueItem({
    queueItemId: 'queue-2', workerRef: 'worker-2', leaseToken: 'token-2',
    now: new Date(now.getTime() + 30_000),
  });
  expect(reclaimed?.queueItemId).toBe('queue-2');
  expect(reclaimed?.leaseToken).toBe('token-2');
  expect(reclaimed?.claimedBy).toBe('worker-2');
  expect(reclaimed?.attemptCount).toBe(2);
});

test('outbox claims reclaim pending and expired claimed effects', async () => {
  const repository = new InMemoryRuntimeRepository();
  const now = new Date();
  const effect: ClaimedOutboxEffect & { availableAt: Date } = {
    effectId: 'effect-1', ownerRef: 'owner-1', runRef: null, effectKind: 'notify', status: 'pending',
    attemptCount: 0, leaseToken: '', leaseUntil: new Date(0), data: { retry_policy: { mode: 'safe_retry' } }, availableAt: now,
  };
  repository.outbox.push(effect);
  const firstClaim = await repository.leaseOutbox({
    effectId: 'effect-1', workerRef: 'worker-1', leaseToken: 'token-1',
    now: new Date(now.getTime() + 1_000),
  });
  expect(firstClaim?.leaseToken).toBe('token-1');

  const beforeExpiry = await repository.leaseOutbox({
    effectId: 'effect-1', retryMode: 'safe_retry', workerRef: 'worker-2', leaseToken: 'token-2',
    now: new Date(now.getTime() + 10_000),
  });
  expect(beforeExpiry).toBeUndefined();

  const reclaimed = await repository.leaseOutbox({
    effectId: 'effect-1', retryMode: 'safe_retry', workerRef: 'worker-2', leaseToken: 'token-2',
    now: new Date(now.getTime() + 31_000),
  });
  expect(reclaimed?.status).toBe('claimed');
  expect(reclaimed?.leaseToken).toBe('token-2');
  expect(reclaimed?.attemptCount).toBe(2);
});

test('expired uncertain outbox effects are not automatically reclaimed', async () => {
  const repository = new InMemoryRuntimeRepository();
  const now = new Date();
  const effect: ClaimedOutboxEffect & { availableAt: Date } = {
    effectId: 'effect-uncertain', ownerRef: 'owner-1', runRef: null, effectKind: 'hermes_create_run', status: 'pending',
    attemptCount: 0, leaseToken: '', leaseUntil: new Date(0), data: {}, availableAt: now,
  };
  repository.outbox.push(effect);
  expect(await repository.leaseOutbox({ effectId: effect.effectId, workerRef: 'worker-1', leaseToken: 'token-1', now })).toBeTruthy();
  expect(await repository.leaseOutbox({ effectId: effect.effectId, workerRef: 'worker-2', leaseToken: 'token-2', now: new Date(now.getTime() + 31_000) })).toBeUndefined();
  expect(repository.outbox[0]?.leaseToken).toBe('token-1');
});

test('projection version cannot be created with a non-zero expected version', async () => {
  const repository = new InMemoryRuntimeRepository();
  const projection = await repository.advanceProjectionVersion({
    projectionRef: 'projection-missing', ownerRef: 'owner-1', projectionName: 'missing', expectedVersion: 1,
  });
  expect(projection).toBeUndefined();
  expect(await repository.getProjectionVersion('owner-1', 'missing')).toBeUndefined();
});
