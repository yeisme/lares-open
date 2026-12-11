import { describe, expect, test } from 'bun:test'
import { InMemoryGoalEvidencePort, InMemoryReceiptRepository, InMemoryRunEventRepository, InMemoryRunOutboxRepository, InMemoryRunRepository } from '../src/run-kernel/index.js'

describe('run kernel owner isolation', () => {
  test('foreign owner receives the same not-found result for every kernel read', async () => {
    const runs = new InMemoryRunRepository(); const events = new InMemoryRunEventRepository(); const receipts = new InMemoryReceiptRepository(); const outbox = new InMemoryRunOutboxRepository(); const goals = new InMemoryGoalEvidencePort()
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-private', command_ref: 'cmd-private', payload_digest: 'sha256:private' })
    await receipts.put({ receipt_ref: 'receipt-private', owner_ref: 'owner-a', run_ref: 'run-private', command_ref: 'cmd-private', payload_digest: 'sha256:private', acceptance_ref: 'accept', verification: 'passed', digest: 'sha256:receipt' })
    await outbox.enqueue({ effect_ref: 'effect-private', owner_ref: 'owner-a', run_ref: 'run-private', command_ref: 'cmd-private', payload_digest: 'sha256:private', status: 'pending' })
    const event = { schema: 'assistant.run_event.v1' as const, observation_kind: 'run_event' as const, event_ref: 'event-private', owner_ref: 'owner-a', dedupe_key: 'event-private', run_id: 'run-private', kind: 'turn.started' as const, source: 'native' as const, started_at: '2026-01-01T00:00:00.000Z', seq: 1 }
    await events.append(event)
    expect(await runs.read('run-private', 'owner-b')).toBeNull()
    expect(await events.read('run-private', 'owner-b')).toEqual([])
    expect(await receipts.read('receipt-private', 'owner-b')).toBeNull()
    expect(await outbox.read('effect-private', 'owner-b')).toBeNull()
    expect(await goals.read('goal-private', 'owner-b')).toEqual([])
  })

  test('foreign owner cannot mutate a run and does not learn whether it exists', async () => {
    const runs = new InMemoryRunRepository()
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-private', command_ref: 'cmd-private', payload_digest: 'sha256:private' })
    await expect(runs.transition({ owner_ref: 'owner-b', run_ref: 'run-private', expected_revision: 0, event: { event_ref: 'foreign', to: 'queued' } })).rejects.toMatchObject({ code: 'owner_not_found' })
    await expect(runs.transition({ owner_ref: 'owner-b', run_ref: 'missing', expected_revision: 0, event: { event_ref: 'foreign', to: 'queued' } })).rejects.toMatchObject({ code: 'owner_not_found' })
  })
})
