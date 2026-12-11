import { randomUUID } from 'node:crypto'
import type { OutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import { parseOutcomeReport } from '../../../packages/contracts/src/proactive/outcome-report.js'
import { ControlPlaneApiError } from '../errors.js'
import { ProactiveStore } from './store.js'
import { assertTrustedRollbackAction, rollbackActionRefFromCommand } from './rollback-action.js'

export type OutcomeResolution = { report: OutcomeReport; replayed: boolean }
export type ReportDecisionAction = { label: string; kind: 'create_followup_run' | 'open_diff' | 'archive' }
export type ReportDecisionResolution = { report: OutcomeReport; replayed: boolean; action?: ReportDecisionAction }

const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`

function invalidReport(reason: string): never {
  throw new ControlPlaneApiError(400, 'invalid_argument', reason, false, 'fix_outcome_report')
}

function assertRollbackStatement(report: OutcomeReport): void {
  const undo = report.undoOrContinue
  if (undo.canRollback) {
    if (!undo.rollbackSnapshotId || !undo.rollbackPreview?.trim()) {
      invalidReport('Rollback-capable reports require rollbackSnapshotId and an executable rollbackPreview.')
    }
    if (!undo.suggestedNextActions.some((action) => action.kind === 'open_diff' || action.kind === 'create_followup_run')) {
      invalidReport('Rollback-capable reports require a follow-up or diff action.')
    }
    return
  }
  if (!undo.rollbackPreview?.trim()) {
    invalidReport('Reports that cannot be rolled back must explain why in rollbackPreview.')
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

function normalizeRollbackCommand(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {}
  if (!isRecord(input.undoOrContinue) || !isRecord(input.undoOrContinue.rollback)) return input
  const rollback = input.undoOrContinue.rollback
  if (!Object.prototype.hasOwnProperty.call(rollback, 'cmd')) return input
  const action = rollbackActionRefFromCommand(rollback.cmd)
  const undo = Object.fromEntries(Object.entries(input.undoOrContinue).filter(([key]) => key !== 'rollback'))
  return { ...input, undoOrContinue: { ...undo, rollbackActionRef: action } }
}

export class OutcomeService {
  constructor(readonly store: ProactiveStore) {}

  async createReport(report: OutcomeReport | unknown, resolutionId: string): Promise<OutcomeResolution> {
    this.store.assertWritable()
    if (!resolutionId.trim()) invalidReport('resolutionId is required for an outcome report.')
    const replayKey = `outcome:${resolutionId}`
    const prior = this.store.resolutions.get(replayKey)
    if (prior && typeof prior === 'object' && 'report' in prior) {
      return { report: (prior as OutcomeResolution).report, replayed: true }
    }
    const parsed = parseOutcomeReport(normalizeRollbackCommand(report))
    if (!parsed.ok) invalidReport(parsed.reason)
    if (parsed.value.undoOrContinue.rollbackActionRef) assertTrustedRollbackAction(parsed.value.undoOrContinue.rollbackActionRef)
    assertRollbackStatement(parsed.value)
    const existing = this.store.reports.get(parsed.value.reportId)
    if (existing) throw new ControlPlaneApiError(409, 'report_exists', 'An outcome report with this reportId already exists.')
    const resolution: OutcomeResolution = { report: parsed.value, replayed: false }
    this.store.reports.set(parsed.value.reportId, parsed.value)
    this.store.resolutions.set(replayKey, resolution)
    this.store.publish('report.ready', { reportId: parsed.value.reportId, runId: parsed.value.runId })
    await this.store.save()
    return resolution
  }

  getReport(reportId: string): OutcomeReport | undefined {
    return this.store.reports.get(reportId)
  }

  getReportForRun(runId: string): OutcomeReport | undefined {
    return [...this.store.reports.values()].find((report) => report.runId === runId)
  }

  async resolveDecision(reportId: string, input: Record<string, unknown>, idempotencyKey: string): Promise<ReportDecisionResolution> {
    this.store.assertWritable()
    if (!idempotencyKey.trim()) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Report decisions require an Idempotency-Key.')
    const decisionId = typeof input.decisionId === 'string' ? input.decisionId.trim() : ''
    const actionKind = typeof input.actionKind === 'string' ? input.actionKind as ReportDecisionAction['kind'] : undefined
    if (!decisionId && !actionKind) throw new ControlPlaneApiError(400, 'invalid_argument', 'decisionId or actionKind is required.')
    const digest = JSON.stringify({ reportId, decisionId, resolved: input.resolved === undefined ? true : input.resolved, actionKind })
    const replayKey = 'report-decision:' + idempotencyKey
    const prior = this.store.resolutions.get(replayKey) as (ReportDecisionResolution & { digest?: string }) | undefined
    if (prior) {
      if (prior.digest && prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different report decision.')
      return { ...prior, replayed: true }
    }
    const report = this.store.reports.get(reportId)
    if (!report) throw new ControlPlaneApiError(404, 'not_found', 'Outcome report not found.')
    let next = report
    if (decisionId) {
      const decision = report.pendingHumanDecisions.find((item) => item.decisionId === decisionId)
      if (!decision) throw new ControlPlaneApiError(404, 'not_found', 'Pending human decision not found.')
      next = { ...report, pendingHumanDecisions: report.pendingHumanDecisions.map((item) => item.decisionId === decisionId ? { ...item, resolved: input.resolved === undefined || input.resolved === true } : item) }
    }
    const action = actionKind ? report.undoOrContinue.suggestedNextActions.find((item) => item.kind === actionKind) : undefined
    if (actionKind && !action) throw new ControlPlaneApiError(409, 'action_not_allowed', 'Suggested report action is not available.')
    this.store.reports.set(reportId, next)
    const result: ReportDecisionResolution = { report: next, replayed: false, ...(action ? { action } : {}) }
    this.store.resolutions.set(replayKey, { ...result, digest })
    await this.store.save()
    return result
  }

  snapshot(): { contracts: unknown[]; checkpoints: unknown[]; triggers: unknown[]; recentReports: OutcomeReport[]; cursor: string; generatedAtIso: string } {
    const checkpoints = [...this.store.checkpoints.values()]
    return {
      contracts: [...this.store.contracts.values()].map((contract) => {
        const assessment = contract.riskAssessment ?? checkpoints.find((checkpoint) => checkpoint.riskAssessment.assessmentId === contract.riskAssessmentId)?.riskAssessment
        if (!assessment) return contract
        const projected = assessment as typeof assessment & { raw?: number; normalized?: number }
        return { ...contract, riskAssessment: { ...projected, ...(projected.rawScore !== undefined ? { raw: projected.raw ?? projected.rawScore } : {}), ...(projected.normalizedScore !== undefined ? { normalized: projected.normalized ?? projected.normalizedScore } : {}) } }
      }),
      checkpoints,
      triggers: [...this.store.triggers.values()],
      recentReports: [...this.store.reports.values()].slice(-50),
      cursor: String(this.store.events.length),
      generatedAtIso: new Date().toISOString(),
    }
  }

  async rollback(reportId: string, idempotencyKey: string): Promise<{ rolledBack: boolean; auditId: string }> {
    this.store.assertWritable()
    if (!idempotencyKey.trim()) throw new ControlPlaneApiError(400, 'invalid_argument', 'idempotencyKey is required for rollback.')
    const replayKey = `rollback:${idempotencyKey}`
    const prior = this.store.resolutions.get(replayKey)
    if (prior && typeof prior === 'object' && 'auditId' in prior) return prior as { rolledBack: boolean; auditId: string }
    const report = this.store.reports.get(reportId)
    if (!report) throw new ControlPlaneApiError(404, 'not_found', 'Outcome report not found.')
    if (!report.undoOrContinue.canRollback || !report.undoOrContinue.rollbackSnapshotId) {
      throw new ControlPlaneApiError(409, 'ROLLBACK_UNAVAILABLE', 'This outcome cannot be rolled back: the report has no reversible snapshot and records the reason in rollbackPreview.', false, 'follow_suggested_next_action')
    }
    const restored = await this.store.restoreRollbackSnapshot(report.undoOrContinue.rollbackSnapshotId)
    if (!restored) throw new ControlPlaneApiError(409, 'ROLLBACK_UNAVAILABLE', 'This outcome references a snapshot, but no executable restore is attached.', false, 'follow_suggested_next_action')
    const result = { rolledBack: true, auditId: id('rollback_audit') }
    this.store.rollbackAudits.push({ auditId: result.auditId, reportId, snapshotId: report.undoOrContinue.rollbackSnapshotId, timestampIso: new Date().toISOString() })
    this.store.resolutions.set(replayKey, result)
    const updated: OutcomeReport = { ...report, status: 'rolled_back' }
    this.store.reports.set(reportId, updated)
    this.store.publish('report.ready', { reportId, runId: report.runId, rolledBack: true, auditId: result.auditId })
    await this.store.save()
    return result
  }
}
