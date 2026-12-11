import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPgliteAssistantDb } from '../db/client.js'
import { migrateAssistantDb } from '../db/migrate.js'
import type { IntentContract } from '../../../packages/contracts/src/proactive/intent-contract.js'
import type { CheckpointRecord } from '../../../packages/contracts/src/proactive/checkpoint.js'
import { ProactiveStore } from './store.js'
import { ProactiveWorkflowEngine } from './workflow-engine.js'

const opened: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  for (const db of opened.splice(0)) await db.close()
})

function draft(): Omit<IntentContract, 'contractId' | 'version' | 'status' | 'createdAtIso' | 'resolvedAtIso' | 'resolvedBy'> {
  return {
    runId: 'run-proactive-1', stationId: 'pane-a', goal: 'Review the pending change', successCriteria: ['A report is produced'],
    inScope: ['src/'], outOfScope: ['secrets/'], plannedSteps: [{ stepId: 'step-1', title: 'Inspect', actionClass: 'observe', targetSummary: 'Inspect files' }],
    assumptions: [{ id: 'assumption-1', text: 'The repository is available', reversible: true }],
    contextRefs: [{ kind: 'project_state', label: 'repository', locator: 'repo:lares', staleWarning: null, capturedAtIso: '2026-11-22T00:00:00.000Z' }],
    clarifyingQuestion: null, riskAssessmentId: 'risk-low', autoStartCountdownSec: null,
  }
}

function checkpoint(kind: CheckpointRecord['kind'], allowedActions: CheckpointRecord['allowedActions'] = ['approve', 'reject', 'defer']): Omit<CheckpointRecord, 'checkpointId' | 'status' | 'createdAtIso' | 'resolution'> {
  return {
    runId: 'run-proactive-1', stationId: 'pane-a', kind, continuationToken: `continue-${kind}`, rollbackSnapshotId: null,
    riskAssessment: { assessmentId: `assessment-${kind}`, dimensions: { uncertainty: 1, errorImpact: 1, irreversibility: 1, externalImpact: 1 }, rawScore: 1, normalizedScore: 0, hardStopReasons: [], decision: 'auto_proceed', rationale: 'safe', evaluatedAtIso: '2026-11-22T00:00:00.000Z' },
    summary: `Checkpoint for ${kind}`, evidencePayload: { kind }, allowedActions, recommendedAction: allowedActions[0]!,
  }
}

test('contract CAS, lifecycle resolution, and hard-stop skip rejection', async () => {
  const store = new ProactiveStore('owner-a')
  const engine = new ProactiveWorkflowEngine(store)
  const contract = await engine.createIntentContract(draft())
  expect(contract.status).toBe('awaiting_confirmation')
  await expect(engine.resolveIntentContract({ contractId: contract.contractId, expectedVersion: 99, decision: 'confirm' })).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
  const confirmed = await engine.resolveIntentContract({ contractId: contract.contractId, expectedVersion: 1, decision: 'confirm' })
  expect(confirmed.status).toBe('confirmed')

  const hard = await engine.createIntentContract({ ...draft(), goal: 'Hard stop', riskAssessmentId: 'hard:external_side_effect' })
  await expect(engine.resolveIntentContract({ contractId: hard.contractId, expectedVersion: 1, decision: 'skip' })).rejects.toMatchObject({ status: 409, code: 'HARD_STOP' })
})

test('confirm persists an amended answer and deferred checkpoints can be resolved once', async () => {
  const store = new ProactiveStore('owner-confirm')
  const engine = new ProactiveWorkflowEngine(store)
  const contract = await engine.createIntentContract({
    ...draft(),
    clarifyingQuestion: { questionId: 'q-confirm', prompt: 'Which scope?', whyItMatters: 'scope', options: [{ optionId: 'src', label: 'src', recommended: true, impactSummary: 'source tree' }], allowFreeText: true, answer: null },
  })
  const confirmed = await engine.resolveIntentContract({ contractId: contract.contractId, expectedVersion: 1, decision: 'confirm', amendedScope: { answer: { optionId: 'src', freeText: 'Use src only' } } })
  expect(confirmed.clarifyingQuestion?.answer?.freeText).toBe('Use src only')
  expect(confirmed.resolutionSource).toBe('user')

  const deferred = await engine.openCheckpoint(checkpoint('first_external_write', ['approve', 'defer']))
  const delayed = await engine.resolveCheckpoint({ checkpointId: deferred.checkpointId, resolutionId: 'defer-once', action: 'defer' })
  expect(delayed.checkpoint.status).toBe('deferred')
  const resolved = await engine.resolveCheckpoint({ checkpointId: deferred.checkpointId, resolutionId: 'resolve-after-defer', action: 'approve' })
  expect(resolved.checkpoint.status).toBe('resolved')
  expect(resolved.checkpoint.resolution?.action).toBe('approve')
})

test('all seven checkpoint kinds enforce allowed actions and return continuation token', async () => {
  const store = new ProactiveStore('owner-a')
  const engine = new ProactiveWorkflowEngine(store)
  const kinds: CheckpointRecord['kind'][] = ['branch_divergence', 'first_external_write', 'assumption_conflict', 'blast_radius_expansion', 'untrusted_instruction_detected', 'cost_budget_exceeded', 'verification_unprovable']
  for (const [index, kind] of kinds.entries()) {
    const openedCheckpoint = await engine.openCheckpoint(checkpoint(kind, ['approve', 'reject', 'defer']))
    await expect(engine.resolveCheckpoint({ checkpointId: openedCheckpoint.checkpointId, resolutionId: `bad-${index}`, action: 'redirect' })).rejects.toMatchObject({ status: 409, code: 'action_not_allowed' })
    if (kind === 'untrusted_instruction_detected') {
      await expect(engine.resolveCheckpoint({ checkpointId: openedCheckpoint.checkpointId, resolutionId: `hard-${index}`, action: 'approve' })).rejects.toMatchObject({ status: 409 })
    } else {
      const result = await engine.resolveCheckpoint({ checkpointId: openedCheckpoint.checkpointId, resolutionId: `good-${index}`, action: 'approve' })
      expect(result.checkpoint.status).toBe('resolved')
      expect(result.resumedContinuationToken).toBe(`continue-${kind}`)
    }
  }
})

test('resolutionId is idempotent and replays the original result', async () => {
  const store = new ProactiveStore('owner-a')
  const engine = new ProactiveWorkflowEngine(store)
  const openedCheckpoint = await engine.openCheckpoint(checkpoint('first_external_write', ['approve']))
  const first = await engine.resolveCheckpoint({ checkpointId: openedCheckpoint.checkpointId, resolutionId: 'resolution-once', action: 'approve', note: 'approved once' })
  const replay = await engine.resolveCheckpoint({ checkpointId: openedCheckpoint.checkpointId, resolutionId: 'resolution-once', action: 'approve', note: 'different retry payload' })
  expect(replay).toEqual(first)
  expect(store.events.filter((event) => event.event === 'checkpoint.resolved')).toHaveLength(1)
})

test('open contracts and checkpoints survive a PGlite restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lares-proactive-'))
  const first = await createPgliteAssistantDb(dataDir)
  opened.push(first)
  await migrateAssistantDb(first.db)
  const firstEngine = new ProactiveWorkflowEngine(await ProactiveStore.open('owner-a', first.db))
  const contract = await firstEngine.createIntentContract(draft())
  const openCheckpoint = await firstEngine.openCheckpoint(checkpoint('verification_unprovable', ['observe_only']))
  await first.close()
  opened.pop()

  const second = await createPgliteAssistantDb(dataDir)
  opened.push(second)
  await migrateAssistantDb(second.db)
  const restored = await new ProactiveWorkflowEngine(await ProactiveStore.open('owner-a', second.db)).restore()
  expect(restored.contracts.map((item) => item.contractId)).toEqual([contract.contractId])
  expect(restored.checkpoints.map((item) => item.checkpointId)).toEqual([openCheckpoint.checkpointId])
  await second.close()
  opened.pop()
  rmSync(dataDir, { recursive: true, force: true })
})
