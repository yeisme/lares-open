import { expect, test } from 'bun:test';
import { ControlPlane, FakeHermesAdapter, Store } from '../src/core.js';
import { startScheduler } from '../src/runtime/scheduler.js';

test('scheduler ticks due goals and stops cleanly', async () => {
  const control = new ControlPlane(new Store(), new FakeHermesAdapter());
  control.createGoal('alice', { title: 'scheduled', success_criteria: 'run', check_every_minutes: 0 });
  const scheduler = startScheduler(control, 'alice', { intervalMs: 50, reconcileMs: 50 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await scheduler.stop();
  expect(scheduler.running).toBe(false);
  expect([...control.store.runs.values()]).toHaveLength(1);
});
