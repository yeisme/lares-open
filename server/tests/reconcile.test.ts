import { describe, expect, test } from 'bun:test'
import { InMemoryReconcileEvidenceRepository, InMemoryReceiptRepository, InMemoryRunAuditPort, InMemoryRunRepository, ReceiptGate } from '../src/run-kernel/index.js'
import type { ReconcilePort, WorktreeLeasePort } from '../src/run-kernel/ports.js'
const owner = 'owner-a'
async function fixture() {
  const runs = new InMemoryRunRepository(); const receipts = new InMemoryReceiptRepository(); const evidence = new InMemoryReconcileEvidenceRepository(); const audit = new InMemoryRunAuditPort()
  await runs.admit({ owner_ref: owner, run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'sha256:payload' })
  await runs.transition({ owner_ref: owner, run_ref: 'run-1', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
  await runs.transition({ owner_ref: owner, run_ref: 'run-1', expected_revision: 1, event: { event_ref: 'running', to: 'running' } })
  await runs.transition({ owner_ref: owner, run_ref: 'run-1', expected_revision: 2, event: { event_ref: 'unknown', to: 'unknown', reason: 'process_lost' } })
  const leases: WorktreeLeasePort = { read: async () => null }
  return { runs, receipts, evidence, audit, leases }
}
describe('run-kernel reconcile', () => {
  test('unknown -> reconciling -> terminal effect_confirmed binds original command/ref/digest/revision and audits', async () => {
    const f = await fixture()
    const reconcile: ReconcilePort = { inspect: async (input) => ({ ...input, outcome: 'effect_confirmed', opaque_refs: ['opaque-1'], receipt_ref: 'receipt-confirmed' }) }
    const gate = new ReceiptGate({ ...f, reconcile })
    const result = await gate.reconcile(owner, 'run-1', ['opaque-1'])
    expect(result.outcome).toBe('effect_confirmed'); expect(result.run.status).toBe('succeeded'); expect(result.evidence.command_ref).toBe('cmd-1'); expect(result.evidence.payload_digest).toBe('sha256:payload'); expect(result.evidence.revision).toBe(3); expect(result.evidence.opaque_refs).toEqual(['opaque-1']); expect(f.audit.entries.at(-1)?.action).toBe('run.reconciled')
  })
  test('insufficient keeps unknown after reconciling and never replays the command', async () => {
    const f = await fixture(); let calls = 0
    const reconcile: ReconcilePort = { inspect: async (input) => { calls += 1; return { ...input, outcome: 'insufficient', opaque_refs: [], reason: 'no authoritative evidence' } } }
    const gate = new ReceiptGate({ ...f, reconcile })
    const result = await gate.reconcile(owner, 'run-1')
    expect(result.outcome).toBe('insufficient'); expect(result.run.status).toBe('unknown'); expect(calls).toBe(1); expect((await f.runs.read('run-1', owner))?.command_ref).toBe('cmd-1')
  })
  test('no_effect_proven ends failed while retaining original refs in evidence', async () => {
    const f = await fixture()
    const reconcile: ReconcilePort = { inspect: async (input) => ({ ...input, outcome: 'no_effect_proven', opaque_refs: ['lookup-1'], reason: 'confirmed absent' }) }
    const gate = new ReceiptGate({ ...f, reconcile })
    const result = await gate.reconcile(owner, 'run-1', ['lookup-1'])
    expect(result.run.status).toBe('failed'); expect(result.evidence.outcome).toBe('no_effect_proven'); expect((await f.evidence.read('run-1', owner))).toHaveLength(1)
  })
})
