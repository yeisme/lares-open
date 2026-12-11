import { describe, expect, test } from 'bun:test'
import { InMemoryGoalEvidencePort, InMemoryReceiptRepository, InMemoryRunRepository, ReceiptGate } from '../src/run-kernel/index.js'
import type { AcceptanceRunner, WorktreeLeasePort } from '../src/run-kernel/ports.js'

describe('goal completion boundary', () => {
  test('run success creates no Goal completion; only explicit completion evidence is accepted', async () => {
    const runs = new InMemoryRunRepository(); const receipts = new InMemoryReceiptRepository(); const goals = new InMemoryGoalEvidencePort()
    const leases: WorktreeLeasePort = { read: async () => ({ worktree_ref: 'wt-1', owner_ref: 'owner-a', local_dir: '/tmp/phase3-test', revision: 1, lease_status: 'active', active_writer_run_ref: 'run-goal' }) }
    const runner: AcceptanceRunner = { run: async () => ({ exit_code: 0, stdout: 'ok', duration_ms: 1 }) }
    await runs.admit({ owner_ref: 'owner-a', run_ref: 'run-goal', command_ref: 'cmd-goal', payload_digest: 'sha256:goal' })
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-goal', expected_revision: 0, event: { event_ref: 'queued', to: 'queued' } })
    await runs.transition({ owner_ref: 'owner-a', run_ref: 'run-goal', expected_revision: 1, event: { event_ref: 'running', to: 'running' } })
    const result = await new ReceiptGate({ runs, receipts, leases, runner }).verify({ owner_ref: 'owner-a', run_ref: 'run-goal', acceptance: { command: 'true', argv: ['true'] }, claim: { command_ref: 'cmd-goal', payload_digest: 'sha256:goal' }, worktree_ref: 'wt-1' })
    expect(result.run.status).toBe('succeeded')
    expect(await goals.read('goal-1', 'owner-a')).toEqual([])
    await goals.append({ evidence_ref: 'completion-1', owner_ref: 'owner-a', goal_ref: 'goal-1', run_ref: 'run-goal', receipt_ref: result.receipt?.receipt_ref, kind: 'completion_evidence', digest: 'sha256:completion' })
    expect(await goals.read('goal-1', 'owner-a')).toHaveLength(1)
  })
})
