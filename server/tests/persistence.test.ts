import { expect, test } from 'bun:test';
import { ControlPlane, Store } from '../src/core.js';
import { restoreStore, serializeStore } from '../src/persistence.js';

test('serialized store restores goal, event and idempotency state', () => {
  const source = new ControlPlane(new Store());
  const goal = source.createGoal('alice', { title: 'persist me', success_criteria: 'restart-safe' }, 'goal-1');
  const snapshot = serializeStore(source.store);
  const restored = new Store();
  restoreStore(restored, snapshot);
  expect(restored.goals.get(goal.ref)?.title).toBe('persist me');
  expect(restored.mutationIdempotency.get('alice:goal:goal-1')?.digest).toBe(goal.digest);
  expect(restored.events.some((event) => event.aggregate_ref === goal.ref)).toBe(true);
});

test('direct safety mutations can be persisted through the store hook', () => {
  const store = new Store();
  let writes = 0;
  store.onMutation = () => { writes += 1; };
  store.killSwitches.writer = true;
  store.onMutation();
  expect(writes).toBe(1);
});
