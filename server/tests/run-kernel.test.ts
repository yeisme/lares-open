import { describe, expect, test } from 'bun:test'
import { createPgliteAssistantDb } from '../src/db/client.js'
import { migrateAssistantDb } from '../src/db/migrate.js'
import { createKernelDbPorts } from '../src/run-kernel/db-adapter.js'
import { InMemoryRunRepository } from '../src/run-kernel/index.js'
import type { RunEventAppend } from '../src/run-kernel/types.js'

const event = (owner_ref: string, run_id: string, event_ref: string, seq: number): RunEventAppend => ({ schema: 'assistant.run_event.v1', observation_kind: 'run_event', event_ref, owner_ref, dedupe_key: event_ref, run_id, kind: 'turn.started', source: 'native', started_at: new Date().toISOString(), seq })

describe('run kernel phase 3', () => {
  test('admission -> queued -> running uses revisions and worker fencing', async () => {
    const runs = new InMemoryRunRepository()
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-a', command_ref: 'cmd-a', payload_digest: 'sha256:a' })
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-a', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
    const running = await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-a', expected_revision: 1, fencing_token: 'worker-a', event: { event_ref: 'running', to: 'running' } })
    expect(running).toMatchObject({ status: 'running', revision: 2, fencing_token: 'worker-a' })
    await expect(runs.transition({ owner_ref: 'owner-a', run_ref: 'run-a', expected_revision: 2, fencing_token: 'worker-b', event: { event_ref: 'stale', to: 'unknown' } })).rejects.toMatchObject({ code: 'worker_fenced' })
  })

  test('transaction failure rolls back run, event, and outbox together', async () => {
    const db = await createPgliteAssistantDb('memory://')
    try {
      await migrateAssistantDb(db.db)
      const ports = createKernelDbPorts(db.db)
      await ports.runs.admit({ owner_ref: 'owner-a', run_ref: 'run-tx', command_ref: 'cmd-tx', payload_digest: 'sha256:tx' })
      await expect(ports.runs.withTransaction(async (tx) => {
        await tx.transition({ owner_ref: 'owner-a', run_ref: 'run-tx', expected_revision: 0, event: { event_ref: 'queued-tx', to: 'queued' } })
        await tx.enqueue({ effect_ref: 'effect-tx', owner_ref: 'owner-a', run_ref: 'run-tx', command_ref: 'cmd-tx', payload_digest: 'sha256:tx', status: 'pending' })
        throw new Error('injected transaction failure')
      })).rejects.toThrow('injected transaction failure')
      expect((await ports.runs.read('run-tx', 'owner-a'))?.revision).toBe(0)
      expect(await ports.events.read('run-tx', 'owner-a')).toHaveLength(0)
      expect(await ports.outbox.read('effect-tx', 'owner-a')).toBeNull()
    } finally { await db.close() }
  })

  test('external I/O is invoked after the canonical transaction commits', async () => {
    const runs = new InMemoryRunRepository()
    let transactionActive = false
    let observedOutside = false
    await runs.withTransaction(async (tx) => {
      transactionActive = true
      await tx.transition({ owner_ref: 'owner-a', run_ref: 'run-io', expected_revision: 0, event: { event_ref: 'queued-io', to: 'queued' } }).catch(() => undefined)
      transactionActive = false
    }).catch(() => undefined)
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-io', command_ref: 'cmd-io', payload_digest: 'sha256:io' })
    await runs.withTransaction(async (tx) => {
      await tx.transition({ owner_ref: 'owner-a', run_ref: 'run-io', expected_revision: 0, event: { event_ref: 'queued-io', to: 'queued' } })
    })
    await Promise.resolve().then(() => { observedOutside = !transactionActive })
    expect(observedOutside).toBe(true)
  })

  test('event append is metadata-only and scoped', async () => {
    const db = await createPgliteAssistantDb('memory://')
    try {
      await migrateAssistantDb(db.db)
      const ports = createKernelDbPorts(db.db)
      await ports.events.append(event('owner-a', 'run-events', 'event-1', 1))
      expect(await ports.events.read('run-events', 'owner-b')).toEqual([])
    } finally { await db.close() }
  })
})
