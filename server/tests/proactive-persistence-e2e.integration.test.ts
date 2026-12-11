import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPgliteAssistantDb } from '../src/db/client.js'
import { migrateAssistantDb } from '../src/db/migrate.js'
import { rollbackActionRefFromCommand } from '../src/proactive/rollback-action.js'
import { OutcomeService } from '../src/proactive/outcome-service.js'
import { ProactiveStore } from '../src/proactive/store.js'
import { TriggerScheduler } from '../src/proactive/trigger-scheduler.js'
import { ProactiveWorkflowEngine, type ProactiveExecutionBridge } from '../src/proactive/workflow-engine.js'
import type { OutcomeReport } from '../../packages/contracts/src/proactive/outcome-report.js'
import type { ProactiveTrigger } from '../../packages/contracts/src/proactive/trigger.js'

const opened: Array<{ close: () => Promise<void> }> = []
const tempDirs: string[] = []

afterEach(async () => {
  for (const db of opened.splice(0)) await db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const report = (snapshotId: string): OutcomeReport => ({
  reportId: 'report-restart', runId: 'run-restart', contractId: 'contract-restart', stationId: 'station-restart', status: 'partial_blocked',
  doneItems: [], notDoneItems: [{ id: 'blocked', summary: 'blocked', reason: 'blocked' }], sourcesAndTools: [], claims: [], verifications: [], pendingHumanDecisions: [],
  undoOrContinue: { canRollback: true, rollbackSnapshotId: snapshotId, rollbackPreview: 'Restore the approved worktree snapshot.', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] },
  costSummary: { totalTokens: 1, estimatedUsd: 0, durationSec: 1 }, generatedAtIso: new Date().toISOString(),
})

const trigger = (category: ProactiveTrigger['category'], triggerId: string): ProactiveTrigger => ({
  triggerId, name: category + ' trigger', stationId: 'station-restart', category, lifecycle: 'enabled',
  condition: { expression: 'event.kind == "ready"', summary: 'ready' }, checkIntervalSec: 60,
  dedupeRule: { keyTemplate: 'item:{itemId}', windowSec: 300 },
  quietHours: { enabled: false, timezone: 'UTC', startHHMM: '22:00', endHHMM: '08:00', policyDuringQuiet: 'drop' },
  stopCondition: { kind: 'manual_only_with_max_runs', untilIso: null, goalExpression: null }, maxRuns: 2,
  retryPolicy: { retryOnFailure: true, maxRetries: 1, backoffSec: 30 },
  notifyPolicy: { onStart: true, onCheckpoint: true, onComplete: true, onFailure: true, channel: 'in_app_hud' },
  runCount: 0, lastTriggeredAtIso: null, lastRunId: null, consecutiveFailures: 0,
})

describe('proactive persistence and execution-frame integration', () => {
  test('restart restores amended answers and executes a persisted rollback descriptor exactly once', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lares-proactive-e2e-'))
    tempDirs.push(dataDir)
    const worktree = mkdtempSync(join(tmpdir(), 'lares-proactive-worktree-'))
    tempDirs.push(worktree)
    const file = join(worktree, 'notes.txt')
    writeFileSync(file, 'changed', 'utf8')

    const first = await createPgliteAssistantDb(dataDir)
    opened.push(first)
    await migrateAssistantDb(first.db)
    const store = await ProactiveStore.open('owner-e2e', first.db)
    const workflow = new ProactiveWorkflowEngine(store)
    const contract = await workflow.createIntentContract({
      runId: 'run-restart', stationId: 'station-restart', goal: 'Answer and restore', successCriteria: ['restored'],
      inScope: ['notes.txt'], outOfScope: ['secrets'], plannedSteps: [], assumptions: [], contextRefs: [],
      clarifyingQuestion: { questionId: 'q1', prompt: 'Which file?', whyItMatters: 'scope', options: [{ optionId: 'notes', label: 'notes', recommended: true, impactSummary: 'one file' }], allowFreeText: true, answer: null },
      riskAssessmentId: 'risk-low', autoStartCountdownSec: null,
    })
    const amended = await workflow.resolveIntentContract({ contractId: contract.contractId, expectedVersion: 1, decision: 'amend', amendedScope: { answer: { optionId: 'notes', freeText: 'Use notes.txt' } } })
    expect(amended.clarifyingQuestion?.answer?.freeText).toBe('Use notes.txt')

    const action = rollbackActionRefFromCommand('git restore --staged')
    store.registerRollbackDescriptor('snapshot-restart', {
      rollbackActionRef: action, kind: 'worktree', allowedPaths: ['notes.txt'],
      worktree: { root: worktree, files: [{ path: 'notes.txt', content: 'before' }] },
    })
    await new OutcomeService(store).createReport(report('snapshot-restart'), 'report-resolution')
    await first.close()
    opened.pop()

    const second = await createPgliteAssistantDb(dataDir)
    opened.push(second)
    await migrateAssistantDb(second.db)
    const restored = await ProactiveStore.open('owner-e2e', second.db)
    expect(restored.contracts.get(contract.contractId)?.clarifyingQuestion?.answer?.optionId).toBe('notes')
    expect(restored.rollbackAudits).toHaveLength(0)
    const service = new OutcomeService(restored)
    const result = await service.rollback('report-restart', 'rollback-once')
    expect(result.rolledBack).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('before')
    expect(restored.rollbackAudits).toHaveLength(1)
    expect(await service.rollback('report-restart', 'rollback-once')).toEqual(result)
    expect(restored.rollbackAudits).toHaveLength(1)
  })

  test('checkpoint stop is idempotent and dry-run leaves trigger state, audits, and quiet queue untouched', async () => {
    const store = new ProactiveStore('owner-frame')
    const calls: string[] = []
    const bridge: ProactiveExecutionBridge = {
      resume: () => { calls.push('resume') },
      stop: () => { calls.push('stop') },
    }
    const workflow = new ProactiveWorkflowEngine(store, bridge)
    const checkpoint = await workflow.openCheckpoint({
      runId: 'run-frame', stationId: 'station-frame', kind: 'first_external_write', continuationToken: 'continue-frame', rollbackSnapshotId: null,
      riskAssessment: { assessmentId: 'risk', dimensions: { uncertainty: 1, errorImpact: 1, irreversibility: 1, externalImpact: 1 }, rawScore: 1, normalizedScore: 0, hardStopReasons: [], decision: 'auto_proceed', rationale: 'test', evaluatedAtIso: new Date().toISOString() },
      summary: 'frame', evidencePayload: {}, allowedActions: ['reject', 'defer'], recommendedAction: 'defer',
    })
    const first = await workflow.resolveCheckpoint({ checkpointId: checkpoint.checkpointId, resolutionId: 'frame-once', action: 'defer', note: 'stop' })
    const replay = await workflow.resolveCheckpoint({ checkpointId: checkpoint.checkpointId, resolutionId: 'frame-once', action: 'defer', note: 'late callback' })
    expect(replay).toEqual(first)
    expect(calls).toEqual(['stop'])

    const scheduler = new TriggerScheduler(store)
    for (const category of ['time', 'event', 'state', 'user_behavior'] as const) await scheduler.createOrUpdate(trigger(category, 'trigger-' + category))
    const before = { audits: store.audits.length, quiet: store.quietQueue.length, runs: store.triggers.get('trigger-event')?.runCount }
    const dry = await scheduler.dryRun('trigger-event', { itemId: 'dry', actionClass: 'side_effect' }, '2026-11-28T12:00:00.000Z')
    expect(dry.decision).toBe('fire')
    expect({ audits: store.audits.length, quiet: store.quietQueue.length, runs: store.triggers.get('trigger-event')?.runCount }).toEqual(before)
  })

  test('confirm answer survives a PGlite restart', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'lares-proactive-confirm-'))
    tempDirs.push(dataDir)
    const first = await createPgliteAssistantDb(dataDir)
    opened.push(first)
    await migrateAssistantDb(first.db)
    const workflow = new ProactiveWorkflowEngine(await ProactiveStore.open('owner-confirm-restart', first.db))
    const contract = await workflow.createIntentContract({
      runId: 'run-confirm', stationId: 'station-confirm', goal: 'Confirm with answer', successCriteria: ['saved'], inScope: ['src'], outOfScope: ['secrets'], plannedSteps: [], assumptions: [], contextRefs: [],
      clarifyingQuestion: { questionId: 'q-confirm', prompt: 'Which folder?', whyItMatters: 'scope', options: [{ optionId: 'src', label: 'src', recommended: true, impactSummary: 'source' }], allowFreeText: true, answer: null }, riskAssessmentId: 'risk-confirm', autoStartCountdownSec: null,
    })
    await workflow.resolveIntentContract({ contractId: contract.contractId, expectedVersion: 1, decision: 'confirm', amendedScope: { answer: { optionId: 'src', freeText: 'Only src' } } })
    await first.close()
    opened.pop()
    const second = await createPgliteAssistantDb(dataDir)
    opened.push(second)
    await migrateAssistantDb(second.db)
    const restored = await ProactiveStore.open('owner-confirm-restart', second.db)
    expect(restored.contracts.get(contract.contractId)?.clarifyingQuestion?.answer).toMatchObject({ optionId: 'src', freeText: 'Only src' })
  })
})
