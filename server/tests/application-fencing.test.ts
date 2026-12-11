import { describe, expect, test } from 'bun:test';
import { InMemoryRunOutboxRepository, InMemoryRunRepository, RunKernelError } from '../src/run-kernel/index.js';

describe('application outbox fencing and settle boundaries', () => {
  test('lease expiry/new attempt fences old worker settlement', async () => {
    const outbox = new InMemoryRunOutboxRepository();
    await outbox.enqueue({ effect_ref: 'w3-effect', owner_ref: 'owner-a', run_ref: 'run-a', command_ref: 'cmd-a', payload_digest: 'sha256:a', status: 'leased', fencing_token: 'new-token' });
    await expect(outbox.ack('w3-effect', 'owner-a', 'expired-old-token')).rejects.toMatchObject({ code: 'worker_fenced' });
    expect((await outbox.read('w3-effect', 'owner-a'))?.status).toBe('leased');
  });

  test('duplicate settle is replay-safe and owner scoped', async () => {
    const outbox = new InMemoryRunOutboxRepository();
    await outbox.enqueue({ effect_ref: 'w3-duplicate', owner_ref: 'owner-a', run_ref: 'run-a', command_ref: 'cmd-a', payload_digest: 'sha256:a', status: 'leased', fencing_token: 'token-a' });
    const first = await outbox.ack('w3-duplicate', 'owner-a', 'token-a');
    const duplicate = await outbox.ack('w3-duplicate', 'owner-a', 'token-a');
    expect(duplicate).toEqual(first); expect(await outbox.read('w3-duplicate', 'owner-b')).toBeNull();
  });

  test('stale run fencing token cannot settle a newer attempt', async () => {
    const runs = new InMemoryRunRepository();
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'w3-run', command_ref: 'cmd-a', payload_digest: 'sha256:a' });
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'w3-run', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } });
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'w3-run', expected_revision: 1, fencing_token: 'new-token', event: { event_ref: 'running', to: 'running' } });
    await expect(runs.transition({ owner_ref: 'owner-a', run_ref: 'w3-run', expected_revision: 2, fencing_token: 'old-token', event: { event_ref: 'succeeded', to: 'succeeded' } })).rejects.toBeInstanceOf(RunKernelError);
    expect((await runs.read('w3-run', 'owner-a'))?.status).toBe('running');
  });
});
