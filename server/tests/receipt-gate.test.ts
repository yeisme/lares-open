import { describe, expect, test } from 'bun:test'
import { InMemoryGoalEvidencePort, InMemoryReceiptRepository, InMemoryReconcileEvidenceRepository, InMemoryRunAuditPort, InMemoryRunRepository, ReceiptGate, RunKernelError } from '../src/run-kernel/index.js'
import type { AcceptanceRunner, WorktreeLeasePort } from '../src/run-kernel/ports.js'
const owner = 'owner-a'
const command = { command: 'bun test acceptance', argv: ['bun', '-e', 'process.exit(0)'] }
function fixture(result: { exit_code: number; timed_out?: boolean } = { exit_code: 0 }) {
  const runs = new InMemoryRunRepository()
  const receipts = new InMemoryReceiptRepository()
  const evidence = new InMemoryReconcileEvidenceRepository()
  const audit = new InMemoryRunAuditPort()
  const goals = new InMemoryGoalEvidencePort()
  const lease: WorktreeLeasePort = { read: async () => ({ worktree_ref: 'wt-1', owner_ref: owner, local_dir: '/tmp/lares-gate', revision: 7, lease_status: 'active', active_writer_run_ref: 'run-1' }) }
  const runner: AcceptanceRunner = { run: async () => ({ ...result, duration_ms: 3 }) }
  return { runs, receipts, evidence, audit, goals, runner, gate: new ReceiptGate({ runs, receipts, evidence, audit, leases: lease, runner }) }
}
async function running(runs: InMemoryRunRepository) {
  await runs.admit({ owner_ref: owner, run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'sha256:payload' })
  await runs.transition({ owner_ref: owner, run_ref: 'run-1', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
  await runs.transition({ owner_ref: owner, run_ref: 'run-1', expected_revision: 1, event: { event_ref: 'running', to: 'running' } })
}
describe('ReceiptGate', () => {
  test('executor self-reported completion cannot settle without a matching control-plane claim and gate', async () => {
    const f = fixture(); await running(f.runs)
    await expect(f.gate.verify({ owner_ref: owner, run_ref: 'run-1', worktree_ref: 'wt-1', acceptance: command, claim: { command_ref: 'wrong', payload_digest: 'sha256:payload', exit_code: 0 } })).rejects.toBeInstanceOf(RunKernelError)
    expect((await f.runs.read('run-1', owner))?.status).toBe('running'); expect(f.receipts.receipts.size).toBe(0)
  })
  test('control-plane measured exit code decides receipt, ignoring executor claim', async () => {
    const f = fixture({ exit_code: 7 }); await running(f.runs)
    const result = await f.gate.verify({ owner_ref: owner, run_ref: 'run-1', worktree_ref: 'wt-1', acceptance: command, claim: { command_ref: 'cmd-1', payload_digest: 'sha256:payload', exit_code: 0 } })
    expect(result.decision).toBe('rejected'); expect(result.result.exit_code).toBe(7); expect(result.receipt?.acceptance_exit_code).toBe(7); expect(result.receipt?.executor_claimed_exit_code).toBe(0)
    expect(result.run.status).toBe('failed')
  })
  test('accepted receipt does not write Goal completion evidence or change Goal state', async () => {
    const f = fixture(); await running(f.runs)
    const result = await f.gate.verify({ owner_ref: owner, run_ref: 'run-1', worktree_ref: 'wt-1', acceptance: command, claim: { command_ref: 'cmd-1', payload_digest: 'sha256:payload', exit_code: 0 } })
    expect(result.run.status).toBe('succeeded'); expect(await f.goals.read('goal-1', owner)).toEqual([]); expect(f.audit.entries.at(-1)?.action).toBe('run.receipt_gate')
  })
  test('missing lease enters unknown and requires reconcile', async () => {
    const f = fixture(); await running(f.runs); const noLease: WorktreeLeasePort = { read: async () => null }
    const gate = new ReceiptGate({ runs: f.runs, receipts: f.receipts, leases: noLease, audit: f.audit, runner: f.runner })
    const result = await gate.verify({ owner_ref: owner, run_ref: 'run-1', worktree_ref: 'missing', acceptance: command, claim: { command_ref: 'cmd-1', payload_digest: 'sha256:payload' } })
    expect(result.decision).toBe('reconcile_required'); expect(result.run.status).toBe('unknown')
  })
})
