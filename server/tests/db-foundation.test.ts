import { expect, test } from 'bun:test';
import { getTableName } from 'drizzle-orm';
import {
  assistantCommandReceipts,
  assistantEvents,
  assistantInteractionLanes,
  assistantOutboxEffects,
  assistantProjectionVersions,
  assistantQueueItems,
  assistantWorkerLeases,
  assistantWorktreeLeases,
} from '../src/db/schema.js';
import {
  InMemoryQueueRepository,
  admitQueueItem,
  applyQueueClaim,
  claimNextQueueItem,
  type QueueItem,
} from '../src/db/queue-repository.js';

test('Lane B schema exports the durable foundation tables', () => {
  expect([
    assistantProjectionVersions,
    assistantEvents,
    assistantQueueItems,
    assistantWorkerLeases,
    assistantInteractionLanes,
  ].map(getTableName)).toEqual([
    'assistant_projection_versions',
    'assistant_events',
    'assistant_queue_items',
    'assistant_worker_leases',
    'assistant_interaction_lanes',
  ]);
  expect([assistantCommandReceipts, assistantOutboxEffects, assistantWorktreeLeases].map(getTableName)).toEqual([
    'assistant_command_receipts',
    'assistant_outbox_effects',
    'assistant_worktree_leases',
  ]);
});

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  queue_item_id: 'q-1',
  owner_ref: 'owner-1',
  lane_ref: 'lane-1',
  item_kind: 'command',
  payload: { value: 1 },
  status: 'queued',
  priority: 1,
  available_at: '2026-01-01T00:00:00.000Z',
  attempt_count: 0,
  max_attempts: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('admission is pure and rejects duplicate or saturated work', () => {
  const existing = [item()];
  expect(admitQueueItem({
    queue_item_id: 'q-2', owner_ref: 'owner-1', lane_ref: 'lane-1', item_kind: 'command', payload: {}, dedupe_key: 'same',
  }, [...existing, item({ queue_item_id: 'q-old', dedupe_key: 'same', status: 'cancelled' })]).accepted).toBe(true);
  expect(admitQueueItem({
    queue_item_id: 'q-1', owner_ref: 'owner-1', lane_ref: 'lane-1', item_kind: 'command', payload: {},
  }, existing)).toEqual({ accepted: false, reason: 'duplicate' });
  expect(admitQueueItem({
    queue_item_id: 'q-2', owner_ref: 'owner-1', lane_ref: 'lane-1', item_kind: 'command', payload: {},
  }, existing, { laneCapacity: 1 })).toEqual({ accepted: false, reason: 'lane_saturated' });
  expect(existing[0].status).toBe('queued');
});

test('claim selects priority, returns a copy, and applies explicitly', () => {
  const items = [
    item({ queue_item_id: 'low', priority: 1 }),
    item({ queue_item_id: 'high', priority: 5 }),
  ];
  const claim = claimNextQueueItem(items, { workerRef: 'worker-1', now: '2026-01-01T00:01:00.000Z', leaseMs: 10_000 });
  expect(claim?.queue_item_id).toBe('high');
  expect(claim?.status).toBe('claimed');
  expect(items[1].status).toBe('queued');
  expect(applyQueueClaim(items, claim!)).toBe(true);
  expect(items[1].claimed_by).toBe('worker-1');
});

test('in-memory repository provides admission and claim flow without SQL', () => {
  const repository = new InMemoryQueueRepository();
  expect(repository.admit({
    queue_item_id: 'q-1', owner_ref: 'owner-1', lane_ref: 'lane-1', item_kind: 'command', payload: { ok: true },
  }).accepted).toBe(true);
  expect(repository.claim({ workerRef: 'worker-1', ownerRef: 'owner-1', now: new Date(), leaseMs: 1_000 })?.status).toBe('claimed');
  expect(repository.items[0].claimed_by).toBe('worker-1');
});
