import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPgliteAssistantDb } from '../db/client.js'
import { migrateAssistantDb } from '../db/migrate.js'
import { ProactiveStore } from './store.js'
import { ProactiveWorkflowEngine } from './workflow-engine.js'
import { OutcomeService } from './outcome-service.js'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'

const opened: Array<{ close: () => Promise<void> }> = []
afterEach(async () => { for (const db of opened.splice(0)) await db.close() })

const report = (overrides: Partial<OutcomeReport> = {}): OutcomeReport => ({
  reportId: 'persist-report', runId: 'run-persist', contractId: 'contract-persist', stationId: 'station-persist', status: 'partial_blocked',
  doneItems: [], notDoneItems: [{ id: 'blocked', summary: 'blocked', reason: 'blocked' }],
  sourcesAndTools: [], claims: [], verifications: [], pendingHumanDecisions: [],
  undoOrContinue: { canRollback: false, rollbackSnapshotId: null, rollbackPreview: '不可撤销：没有快照。', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] },
  costSummary: { totalTokens: 1, estimatedUsd: 0, durationSec: 1 }, generatedAtIso: new Date().toISOString(), ...overrides,
})

test('HTTP store persistence restores all four collections and event cursor after restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'lares-proactive-http-'))
  const first = await createPgliteAssistantDb(dataDir); opened.push(first); await migrateAssistantDb(first.db)
  const store = await ProactiveStore.open('owner-persist', first.db)
  const workflow = new ProactiveWorkflowEngine(store)
  await workflow.createIntentContract({ runId: 'run', stationId: 'station', goal: 'goal', successCriteria: [], inScope: [], outOfScope: [], plannedSteps: [], assumptions: [], contextRefs: [], clarifyingQuestion: null, riskAssessmentId: 'risk', autoStartCountdownSec: null })
  await workflow.openCheckpoint({ runId: 'run', stationId: 'station', kind: 'verification_unprovable', continuationToken: 'continue', rollbackSnapshotId: null, riskAssessment: { assessmentId: 'a', dimensions: { uncertainty: 1, errorImpact: 1, irreversibility: 1, externalImpact: 1 }, rawScore: 1, normalizedScore: 1, hardStopReasons: [], decision: 'auto_proceed', rationale: 'test', evaluatedAtIso: new Date().toISOString() }, summary: 'check', evidencePayload: {}, allowedActions: ['observe_only'], recommendedAction: 'observe_only' })
  store.triggers.set('trigger-persist', { triggerId: 'trigger-persist' } as never)
  await new OutcomeService(store).createReport(report(), 'resolution-persist')
  const cursor = store.events.length
  await first.close(); opened.pop()
  const second = await createPgliteAssistantDb(dataDir); opened.push(second); await migrateAssistantDb(second.db)
  const restored = await ProactiveStore.open('owner-persist', second.db)
  expect(restored.contracts.size).toBe(1); expect(restored.checkpoints.size).toBe(1); expect(restored.triggers.size).toBe(1); expect(restored.reports.size).toBe(1)
  expect(restored.eventsSince(cursor)).toEqual([])
})

test('DB write failure restores the previous snapshot and rejects the write', async () => {
  const failingDb = {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => { throw new Error('db_down') } }) }),
  }
  const store = await ProactiveStore.open('owner-fail', failingDb as never)
  store.contracts.set('new-contract', {} as never)
  await expect(store.save()).rejects.toThrow('db_down')
  expect(store.contracts.has('new-contract')).toBe(false)
})

test('rollback restores an attached snapshot and records the audit result', async () => {
  const store = new ProactiveStore('owner-rollback')
  let restored = false
  store.registerRollbackSnapshot('snapshot-1', () => { restored = true })
  const service = new OutcomeService(store)
  await service.createReport(report({ reportId: 'reversible', undoOrContinue: { canRollback: true, rollbackSnapshotId: 'snapshot-1', rollbackPreview: 'restore snapshot', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] } }), 'resolution-reversible')
  const result = await service.rollback('reversible', 'rollback-reversible')
  expect(restored).toBe(true); expect(result.rolledBack).toBe(true); expect(store.rollbackAudits).toHaveLength(1)
  expect(store.events.at(-1)?.payload).toMatchObject({ reportId: 'reversible', auditId: result.auditId })
})
