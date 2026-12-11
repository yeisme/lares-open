import { expect, test } from 'bun:test';
import { ControlPlane, FakeHermesAdapter, Store, type RuntimeRepositoryLike } from '../src/core.js';

class MockRuntimeRepository implements RuntimeRepositoryLike {
  admissions: Array<Parameters<RuntimeRepositoryLike['admitRun']>[0]> = [];
  claims: Array<Parameters<RuntimeRepositoryLike['claimQueueItem']>[0]> = [];
  failAdmission = false;
  claimResult: { queueItemId: string; data?: Record<string, unknown> } | undefined;

  async admitRun(input: Parameters<RuntimeRepositoryLike['admitRun']>[0]) {
    if (this.failAdmission) throw new Error('admission failed');
    this.admissions.push(input);
    return {};
  }

  async claimQueueItem(input: Parameters<RuntimeRepositoryLike['claimQueueItem']>[0]) {
    this.claims.push(input);
    return this.claimResult;
  }
}

function queuedControl(repository: MockRuntimeRepository) {
  const previous = process.env.PA_ASYNC_WORKER;
  process.env.PA_ASYNC_WORKER = 'true';
  const control = new ControlPlane(new Store(), new FakeHermesAdapter(), undefined, repository);
  return {
    control,
    restore: () => {
      if (previous === undefined) delete process.env.PA_ASYNC_WORKER;
      else process.env.PA_ASYNC_WORKER = previous;
    },
  };
}

test('postgres wiring admits before exposing a queued run and uses run ref as queue id', async () => {
  const repository = new MockRuntimeRepository();
  const { control, restore } = queuedControl(repository);
  try {
    const goal = control.createGoal('alice', { title: 'queued', success_criteria: 'admit' });
    control.store.bots.set('bot-1', {
      bot_ref: 'bot-1', owner_ref: 'alice', display_name: 'Busy', role_summary: 'test',
      authority: 'product_run_facade', canonical_chat_ref: 'bot-1', live_owner_state: 'busy',
      delivery_state: 'queued', status_note: 'test', updated_at: new Date().toISOString(),
    });
    const active = await control.startRun('alice', goal, 'lead', 'schedule', 'active-key', { bot_ref: 'bot-1' });
    const run = await control.startRun('alice', goal, 'lead', 'schedule', 'key-1', {
      brief: 'task',
      runtime_ref: 'rt_herdr_core',
      template_name: 'general',
      worktree_ref: 'wt-1',
      worktree_mode: 'inherit_readonly',
      bot_ref: 'bot-1',
      parent_terminal_id: 'term-1',
    });
    expect(repository.admissions).toHaveLength(1);
    expect(repository.admissions[0]?.runRef).toBe(run.ref);
    expect((repository.admissions[0]?.queue as { queueItemId: string }).queueItemId).toBe(run.ref);
    expect(repository.admissions[0]?.data).toMatchObject({ brief: 'task', parent_terminal_id: 'term-1', runtime_ref: 'rt_herdr_core', template_name: 'general', worktree_ref: 'wt-1', worktree_mode: 'inherit_readonly' });
    expect(control.store.runs.get(run.ref)).toBe(run);
  } finally {
    control.dispose();
    restore();
  }
});

test('failed postgres admission does not add the run to the in-memory map', async () => {
  const repository = new MockRuntimeRepository();
  repository.failAdmission = true;
  const { control, restore } = queuedControl(repository);
  try {
    const goal = control.createGoal('alice', { title: 'queued', success_criteria: 'rollback' });
    control.store.bots.set('bot-1', {
      bot_ref: 'bot-1', owner_ref: 'alice', display_name: 'Busy', role_summary: 'test',
      authority: 'product_run_facade', canonical_chat_ref: 'bot-1', live_owner_state: 'busy',
      delivery_state: 'queued', status_note: 'test', updated_at: new Date().toISOString(),
    });
    const active = await control.startRun('alice', goal, 'lead', 'schedule', 'active-key', { bot_ref: 'bot-1' });
    await expect(control.startRun('alice', goal, 'lead', 'schedule', 'key-2', { bot_ref: 'bot-1', brief: 'task' })).rejects.toThrow('admission failed');
    expect(control.store.runs.get(active.ref)).toBe(active);
    expect(control.store.runs.size).toBe(1);
  } finally {
    control.dispose();
    restore();
  }
});

test('memory mode keeps the synchronous claim path when no repository is wired', async () => {
  const previous = process.env.PA_ASYNC_WORKER;
  process.env.PA_ASYNC_WORKER = 'true';
  const control = new ControlPlane(new Store(), new FakeHermesAdapter());
  try {
    const goal = control.createGoal('alice', { title: 'queued', success_criteria: 'memory claim' });
    control.store.bots.set('bot-1', {
      bot_ref: 'bot-1', owner_ref: 'alice', display_name: 'Busy', role_summary: 'test',
      authority: 'product_run_facade', canonical_chat_ref: 'bot-1', live_owner_state: 'busy',
      delivery_state: 'queued', status_note: 'test', updated_at: new Date().toISOString(),
    });
    const active = await control.startRun('alice', goal, 'lead', 'schedule', 'active-key', { bot_ref: 'bot-1' });
    const run = await control.startRun('alice', goal, 'lead', 'schedule', 'memory-key', { bot_ref: 'bot-1' });
    await control.stopRun('alice', active.ref);
    expect(await control.drainQueuedRuns('alice')).toEqual([run]);
    expect(run.status).toBe('running');
  } finally {
    control.dispose();
    if (previous === undefined) delete process.env.PA_ASYNC_WORKER;
    else process.env.PA_ASYNC_WORKER = previous;
  }
});

test('postgres drain skips an unclaimed item and executes only after a successful claim', async () => {
  const repository = new MockRuntimeRepository();
  const { control, restore } = queuedControl(repository);
  try {
    const goal = control.createGoal('alice', { title: 'queued', success_criteria: 'claim' });
    control.store.bots.set('bot-1', {
      bot_ref: 'bot-1', owner_ref: 'alice', display_name: 'Busy', role_summary: 'test',
      authority: 'product_run_facade', canonical_chat_ref: 'bot-1', live_owner_state: 'busy',
      delivery_state: 'queued', status_note: 'test', updated_at: new Date().toISOString(),
    });
    const active = await control.startRun('alice', goal, 'lead', 'schedule', 'active-key', { bot_ref: 'bot-1' });
    const run = await control.startRun('alice', goal, 'lead', 'schedule', 'key-3', { bot_ref: 'bot-1' });
    await control.stopRun('alice', active.ref);
    expect(await control.drainQueuedRuns('alice')).toEqual([]);
    expect(repository.claims[0]?.queueItemId).toBe(run.ref);
    expect(run.queue_state).toBe('queued');

    repository.claimResult = { queueItemId: run.ref, data: { brief: 'from-db' } };
    const drained = await control.drainQueuedRuns('alice');
    expect(drained).toHaveLength(1);
    expect(repository.claims[1]?.queueItemId).toBe(run.ref);
    expect(run.status).toBe('running');
  } finally {
    control.dispose();
    restore();
  }
});
