import { describe, expect, test } from 'bun:test'
import { InMemoryRunOutboxRepository, InMemoryRunRepository, RunKernelError } from '../src/run-kernel/index.js'

describe('run outbox fencing', () => {
  test('stale worker cannot settle a newer attempt', async () => {
    const outbox = new InMemoryRunOutboxRepository()
    await outbox.enqueue({ effect_ref: 'effect-fence', owner_ref: 'owner-a', run_ref: 'run-fence', command_ref: 'cmd-fence', payload_digest: 'sha256:fence', status: 'leased', fencing_token: 'worker-new' })
    await expect(outbox.ack('effect-fence', 'owner-a', 'worker-old')).rejects.toMatchObject({ code: 'worker_fenced' })
    expect((await outbox.read('effect-fence', 'owner-a'))?.status).toBe('leased')
  })

  test('duplicate settle is replay-safe and owner isolated', async () => {
    const outbox = new InMemoryRunOutboxRepository()
    await outbox.enqueue({ effect_ref: 'effect-dup', owner_ref: 'owner-a', run_ref: 'run-dup', command_ref: 'cmd-dup', payload_digest: 'sha256:dup', status: 'leased', fencing_token: 'worker-a' })
    const first = await outbox.ack('effect-dup', 'owner-a', 'worker-a')
    const duplicate = await outbox.ack('effect-dup', 'owner-a', 'worker-a')
    expect(first).toEqual(duplicate)
    expect(await outbox.read('effect-dup', 'owner-b')).toBeNull()
  })

  test('a stale run transition cannot append settlement', async () => {
    const runs = new InMemoryRunRepository()
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-settle', command_ref: 'cmd-settle', payload_digest: 'sha256:settle' })
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-settle', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-settle', expected_revision: 1, fencing_token: 'worker-new', event: { event_ref: 'running', to: 'running' } })
    await expect(runs.transition({ owner_ref: 'owner-a', run_ref: 'run-settle', expected_revision: 2, fencing_token: 'worker-old', event: { event_ref: 'settle', to: 'succeeded' } })).rejects.toBeInstanceOf(RunKernelError)
    expect((await runs.read('run-settle', 'owner-a'))?.status).toBe('running')
  })
})
