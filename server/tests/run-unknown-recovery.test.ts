import { describe, expect, test } from 'bun:test'
import { InMemoryReconcileEvidenceRepository, InMemoryReceiptRepository, InMemoryRunAuditPort, InMemoryRunRepository, ReceiptGate } from '../src/run-kernel/index.js'
import { HerdrReconcilePort } from '../src/run-kernel/herdr-reconcile.js'
import { FakeHerdrCoreClient } from '../src/runtime/herdr-core.js'
import type { ReconcilePort, WorktreeLeasePort } from '../src/run-kernel/ports.js'

async function fixture() {
  const runs = new InMemoryRunRepository(); const evidence = new InMemoryReconcileEvidenceRepository(); const receipts = new InMemoryReceiptRepository(); const audit = new InMemoryRunAuditPort()
  await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-unknown', command_ref: 'cmd-original', payload_digest: 'sha256:original' })
  await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-unknown', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
  await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-unknown', expected_revision: 1, event: { event_ref: 'running', to: 'running' } })
  await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-unknown', expected_revision: 2, event: { event_ref: 'unknown', to: 'unknown', reason: 'transport_timeout' } })
  const leases: WorktreeLeasePort = { read: async () => null }
  return { runs, evidence, receipts, audit, leases }
}

describe('unknown recovery', () => {
  test('unknown is never retried or mapped to failed without reconcile evidence', async () => {
    const f = await fixture(); let calls = 0
    const reconcile: ReconcilePort = { inspect: async (input) => { calls++; return { ...input, outcome: 'insufficient', opaque_refs: [], reason: 'no authoritative evidence' } } }
    const gate = new ReceiptGate({ ...f, reconcile })
    const result = await gate.reconcile('owner-a', 'run-unknown')
    expect(result.outcome).toBe('insufficient'); expect(result.run.status).toBe('unknown'); expect(calls).toBe(1)
    expect((await f.runs.read('run-unknown', 'owner-a'))?.command_ref).toBe('cmd-original')
  })

  test('only no-effect evidence permits a separately admitted command', async () => {
    const f = await fixture()
    const reconcile: ReconcilePort = { inspect: async (input) => ({ ...input, outcome: 'no_effect_proven', opaque_refs: ['lookup'] }) }
    const result = await new ReceiptGate({ ...f, reconcile }).reconcile('owner-a', 'run-unknown')
    expect(result.run.status).toBe('failed')
    const replay = await f.runs.admit({ owner_ref: 'owner-a', run_ref: 'run-new', command_ref: 'cmd-new', payload_digest: 'sha256:new' })
    expect(replay.replayed).toBe(false)
    await expect(f.runs.admit({ owner_ref: 'owner-a', run_ref: 'run-unknown', command_ref: 'cmd-new', payload_digest: 'sha256:new' })).rejects.toThrow()
  })

  test('production Herdr reconcile returns insufficient when evidence is unavailable and never sends a command', async () => {
    const herdr = new FakeHerdrCoreClient(); herdr.connected = false
    const result = await new HerdrReconcilePort(herdr).inspect({ owner_ref: 'owner-a', run_ref: 'run-unknown', command_ref: 'cmd-original', payload_digest: 'sha256:original', revision: 3, opaque_refs: ['herdr:t1'] })
    expect(result).toMatchObject({ outcome: 'insufficient', reason: 'authoritative_herdr_snapshot_unavailable' })
  })
})
