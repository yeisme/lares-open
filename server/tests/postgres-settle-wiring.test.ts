import { expect, test } from 'bun:test';
import { InMemoryRuntimeRepository } from '../src/db/runtime-repository.js';

test('memory durable settle rejects a stale queue lease token', async () => {
  const repository = new InMemoryRuntimeRepository();
  await repository.admitRun({
    runRef: 'run-settle', ownerRef: 'owner', data: {},
    queue: { queueItemId: 'run-settle', itemKind: 'run' },
  });
  const first = await repository.claimQueueItem({
    queueItemId: 'run-settle', ownerRef: 'owner', workerRef: 'worker-a', leaseToken: 'token-a',
  });
  expect(first?.leaseToken).toBe('token-a');
  const second = await repository.claimQueueItem({
    queueItemId: 'run-settle', ownerRef: 'owner', workerRef: 'worker-b', leaseToken: 'token-b',
    now: new Date(Date.now() + 31_000),
  });
  expect(second?.leaseToken).toBe('token-b');
  await expect(repository.settleExecution({
    queue: { queueItemId: 'run-settle', leaseToken: 'token-a', status: 'completed' },
    run: { runRef: 'run-settle', status: 'completed' },
  })).resolves.toBe(false);
  expect(repository.queue[0]?.leaseToken).toBe('token-b');
});

test('memory durable settle updates queue, run, event, and projection together', async () => {
  const repository = new InMemoryRuntimeRepository();
  await repository.admitRun({
    runRef: 'run-settle-2', ownerRef: 'owner', data: {},
    queue: { queueItemId: 'run-settle-2', itemKind: 'run' },
  });
  const claim = await repository.claimQueueItem({
    queueItemId: 'run-settle-2', ownerRef: 'owner', workerRef: 'worker', leaseToken: 'token',
  });
  expect(claim).toBeTruthy();
  await expect(repository.settleExecution({
    queue: { queueItemId: 'run-settle-2', leaseToken: 'token', status: 'completed' },
    run: { runRef: 'run-settle-2', status: 'completed', summary: 'done' },
    event: { eventId: 'event-settle', ownerRef: 'owner', eventType: 'run.settled', aggregateType: 'run', aggregateRef: 'run-settle-2' },
    projection: { projectionRef: 'projection-settle', ownerRef: 'owner', projectionName: 'runtime', state: { status: 'completed' } },
  })).resolves.toBe(true);
  expect(repository.queue[0]?.status).toBe('completed');
  expect(repository.runs.get('run-settle-2')?.status).toBe('completed');
  expect(repository.events).toHaveLength(1);
  expect(repository.projections.get('owner:runtime')?.version).toBe(1);
});
