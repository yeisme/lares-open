import { expect, test } from 'bun:test'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import { ProactiveStore } from './store.js'
import { OutcomeService } from './outcome-service.js'

const report = (overrides: Partial<OutcomeReport> = {}): OutcomeReport => ({
  reportId: 'report-a', runId: 'run-a', contractId: 'contract-a', stationId: 'pane-a', status: 'complete_with_assumptions',
  doneItems: [{ id: 'done-1', summary: 'Inspected the requested files.', artifactLocator: 'diff://run-a' }],
  notDoneItems: [{ id: 'not-done-1', summary: 'Deployment was not performed.', reason: 'out_of_scope' }],
  sourcesAndTools: [{ name: 'git diff', kind: 'tool', actionClass: 'observe', callCount: 1, locator: 'command://git-diff' }],
  claims: [{ id: 'claim-1', statement: 'The change is limited to the requested files.', certainty: 'verified', evidenceRef: 'diff://run-a' }, { id: 'claim-2', statement: 'No untracked production dependency is assumed.', certainty: 'assumption', evidenceRef: null }],
  verifications: [{ id: 'verify-1', kind: 'command', label: 'Focused tests', commandOrTarget: 'bun test', passed: true, rawOutputExcerpt: '1 pass' }],
  pendingHumanDecisions: [{ decisionId: 'decision-1', prompt: 'Approve deployment?', defaultRecommendation: 'Keep deferred', impactIfSkipped: 'Deployment remains undone.', resolved: false }],
  undoOrContinue: { canRollback: false, rollbackSnapshotId: null, rollbackPreview: '不可撤销：仅执行了只读检查，没有产生可恢复的写入快照。', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] },
  costSummary: { totalTokens: 100, estimatedUsd: 0.01, durationSec: 2 }, generatedAtIso: '2026-11-22T00:00:00.000Z', ...overrides,
})

test('stores a complete report with explicit not-done and non-rollback reason', async () => {
  const service = new OutcomeService(new ProactiveStore('owner-a'))
  const result = await service.createReport(report(), 'resolution-a')
  expect(result.replayed).toBe(false)
  expect(result.report.notDoneItems).toHaveLength(1)
  expect(result.report.notDoneItems[0]?.summary).toContain('not')
  expect(result.report.undoOrContinue.canRollback).toBe(false)
  expect(result.report.undoOrContinue.rollbackPreview).toContain('不可撤销')
})

test('same resolutionId replays one report without a second event', async () => {
  const store = new ProactiveStore('owner-a')
  const service = new OutcomeService(store)
  const first = await service.createReport(report(), 'resolution-once')
  const replay = await service.createReport({ ...report(), reportId: 'report-other' }, 'resolution-once')
  expect(first.replayed).toBe(false)
  expect(replay.replayed).toBe(true)
  expect(replay.report.reportId).toBe('report-a')
  expect(store.reports.size).toBe(1)
  expect(store.events.filter((event) => event.event === 'report.ready')).toHaveLength(1)
})

test('Herdr rollback.cmd is converted to a redacted trusted action reference', async () => {
  const service = new OutcomeService(new ProactiveStore('owner-a'))
  const raw = { ...report(), reportId: 'report-herdr-rollback', undoOrContinue: { ...report().undoOrContinue, canRollback: true, rollbackSnapshotId: 'snapshot-herdr', rollback: { cmd: 'git restore --staged .env.production' } } }
  const result = await service.createReport(raw, 'resolution-herdr-rollback')
  expect(result.report.undoOrContinue.rollbackActionRef?.capability).toBe('git.restore_staged')
  expect(result.report.undoOrContinue.rollbackActionRef?.redactedCommand).toBe('git restore --staged <approved-path>')
  expect(JSON.stringify(result.report)).not.toContain('git restore --staged .env.production')
})

test('rollback requires an executable snapshot or explicitly reports unavailable', async () => {
  const service = new OutcomeService(new ProactiveStore('owner-a'))
  await service.createReport(report(), 'resolution-a')
  await expect(service.rollback('report-a', 'rollback-a')).rejects.toMatchObject({ status: 409, code: 'ROLLBACK_UNAVAILABLE' })

  const reversible = report({ reportId: 'report-b', undoOrContinue: { canRollback: true, rollbackSnapshotId: 'snapshot-b', rollbackPreview: 'Run rollback snapshot snapshot-b before continuing.', suggestedNextActions: [{ label: 'Open diff', kind: 'open_diff' }] } })
  const store = new ProactiveStore('owner-a')
  const reversibleService = new OutcomeService(store)
  await reversibleService.createReport(reversible, 'resolution-b')
  let restored = false
  store.registerRollbackSnapshot('snapshot-b', () => { restored = true })
  const rolled = await reversibleService.rollback('report-b', 'rollback-b')
  expect(rolled.rolledBack).toBe(true)
  expect(restored).toBe(true)
  expect(store.reports.get('report-b')?.status).toBe('rolled_back')
})
