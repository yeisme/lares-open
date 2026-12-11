import { randomUUID } from 'node:crypto'
import { parseProactiveTrigger, type ProactiveTrigger, type QuietPolicy, type TriggerLifecycle } from '../../../packages/contracts/src/proactive/trigger.js'
import type { RiskDimensions } from '../../../packages/contracts/src/proactive/risk-engine.js'
import { evaluateRisk } from './risk-evaluator.js'
import { ProactiveStore } from './store.js'
import { ProactiveWorkflowEngine } from './workflow-engine.js'
import { AttentionBudget } from './attention-budget.js'
import type { ProactiveExecutionBridge } from './workflow-engine.js'

export interface TriggerEvaluateResult {
  triggerId: string
  decision: 'fire' | 'digest' | 'deduped' | 'quiet_dropped' | 'quiet_queued' | 'exhausted' | 'paused' | 'backoff_waiting'
  dedupeKey: string | null
  runId: string | null
  evaluatedAtIso: string
  dryRun?: boolean
}

export interface TriggerRunAudit {
  auditId: string
  triggerId: string
  dedupeKey: string
  decision: TriggerEvaluateResult['decision']
  runId: string | null
  timestampIso: string
}

const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`
const parseMinutes = (value: string): number => {
  const [hour, minute] = value.split(':').map(Number)
  return hour * 60 + minute
}

function quietState(trigger: ProactiveTrigger, nowIso: string): { quiet: boolean; policy: QuietPolicy } {
  if (!trigger.quietHours.enabled) return { quiet: false, policy: trigger.quietHours.policyDuringQuiet }
  const date = new Date(nowIso)
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: trigger.quietHours.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? NaN)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? NaN)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) throw new Error('invalid_quiet_hours_timezone')
  const current = hour * 60 + minute
  const start = parseMinutes(trigger.quietHours.startHHMM)
  const end = parseMinutes(trigger.quietHours.endHHMM)
  const quiet = start === end ? true : start < end ? current >= start && current < end : current >= start || current < end
  return { quiet, policy: trigger.quietHours.policyDuringQuiet }
}

function expandKey(template: string, payload: Record<string, unknown>): string {
  return template.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const value = payload[key]
    return value === undefined || value === null ? '' : String(value)
  })
}

export class TriggerScheduler {
  private readonly workflow: ProactiveWorkflowEngine

  constructor(readonly store: ProactiveStore, readonly attentionBudget?: AttentionBudget, execution?: ProactiveExecutionBridge) {
    this.workflow = new ProactiveWorkflowEngine(store, execution)
  }

  async createOrUpdate(trigger: ProactiveTrigger): Promise<ProactiveTrigger> {
    this.store.assertWritable()
    const parsed = parseProactiveTrigger(trigger)
    if (!parsed.ok) throw new Error(`invalid_trigger: ${parsed.reason}`)
    this.store.triggers.set(trigger.triggerId, { ...trigger })
    await this.store.save()
    return { ...trigger }
  }

  async setLifecycle(triggerId: string, lifecycle: Extract<TriggerLifecycle, 'enabled' | 'paused'>): Promise<ProactiveTrigger> {
    this.store.assertWritable()
    const trigger = this.store.triggers.get(triggerId)
    if (!trigger) throw new Error('trigger_not_found')
    trigger.lifecycle = lifecycle
    await this.store.save()
    return { ...trigger }
  }

  async evaluateEvent(triggerId: string, eventPayload: Record<string, unknown>, nowIso: string): Promise<TriggerEvaluateResult> {
    return this.evaluate(triggerId, eventPayload, nowIso)
  }

  private async evaluate(triggerId: string, eventPayload: Record<string, unknown>, nowIso: string, queuedAt?: string): Promise<TriggerEvaluateResult> {
    this.store.assertWritable()
    const trigger = this.store.triggers.get(triggerId)
    if (!trigger) throw new Error('trigger_not_found')
    const dedupeKey = expandKey(trigger.dedupeRule.keyTemplate, eventPayload)
    const result = (decision: TriggerEvaluateResult['decision'], runId: string | null = null): TriggerEvaluateResult => ({ triggerId, decision, dedupeKey, runId, evaluatedAtIso: nowIso })
    const audit = async (value: TriggerEvaluateResult): Promise<TriggerEvaluateResult> => {
      this.store.audits.push({ auditId: id('trigger_audit'), triggerId, dedupeKey, decision: value.decision, runId: value.runId, timestampIso: nowIso })
      await this.store.save()
      return value
    }
    if (trigger.lifecycle === 'paused') return audit(result('paused'))
    if (trigger.lifecycle === 'exhausted' || trigger.runCount >= trigger.maxRuns) {
      trigger.lifecycle = 'exhausted'
      return audit(result('exhausted'))
    }
    if (trigger.lifecycle === 'error_backoff' || trigger.consecutiveFailures > 0) {
      const backoffMs = trigger.retryPolicy.backoffSec * 1000 * Math.max(1, 2 ** Math.max(0, trigger.consecutiveFailures - 1))
      if (trigger.lastTriggeredAtIso && Date.parse(nowIso) < Date.parse(trigger.lastTriggeredAtIso) + backoffMs) return audit(result('backoff_waiting'))
      if (trigger.lifecycle === 'error_backoff') trigger.lifecycle = 'enabled'
    }
    const prior = this.store.audits.find((item) => item.triggerId === triggerId && item.dedupeKey === dedupeKey && typeof item.timestampIso === 'string' && Date.parse(nowIso) - Date.parse(item.timestampIso) < trigger.dedupeRule.windowSec * 1000 && (item.decision === 'fire' || (item.decision === 'quiet_queued' && item.timestampIso !== queuedAt)))
    if (prior) return audit(result('deduped'))
    const quiet = quietState(trigger, nowIso)
    if (quiet.quiet && quiet.policy !== 'urgent_hard_stop_only') {
      if (quiet.policy === 'queue_until_end') this.store.quietQueue.push({ triggerId, eventPayload: structuredClone(eventPayload), queuedAtIso: nowIso })
      return audit(result(quiet.policy === 'drop' ? 'quiet_dropped' : 'quiet_queued'))
    }

    const rawRisk = eventPayload.risk && typeof eventPayload.risk === 'object' ? eventPayload.risk as Partial<RiskDimensions> : {}
    const hardStops = Array.isArray(eventPayload.hardStopReasons) ? eventPayload.hardStopReasons.filter((value): value is string => typeof value === 'string') : []
    const assessment = evaluateRisk({ actionClass: eventPayload.actionClass as 'observe' | 'prepare' | 'side_effect' | undefined, dimensions: rawRisk, detectedHardStops: hardStops as never[], summaryContext: `trigger:${triggerId}` })
    if (quiet.quiet && quiet.policy === 'urgent_hard_stop_only' && assessment.decision !== 'hard_pause') return audit(result('quiet_dropped'))
    if (assessment.decision === 'hard_pause') {
      const checkpoint = await this.workflow.openCheckpoint({ runId: id('run'), stationId: trigger.stationId, kind: 'first_external_write', continuationToken: id('continue'), rollbackSnapshotId: null, riskAssessment: assessment, summary: 'Trigger requires human approval before wake', evidencePayload: { triggerId, eventPayload }, allowedActions: ['approve', 'reject', 'defer', 'observe_only'], recommendedAction: 'observe_only' })
      return audit(result('quiet_queued', checkpoint.checkpointId))
    }
    if (assessment.decision === 'soft_pause') {
      const checkpoint = await this.workflow.openCheckpoint({ runId: id('run'), stationId: trigger.stationId, kind: 'assumption_conflict', continuationToken: id('continue'), rollbackSnapshotId: null, riskAssessment: assessment, summary: 'Trigger requires human review before wake', evidencePayload: { triggerId, eventPayload }, allowedActions: ['approve', 'reject', 'defer', 'observe_only'], recommendedAction: 'observe_only' })
      return audit(result('quiet_queued', checkpoint.checkpointId))
    }
    if (this.attentionBudget) {
      const attention = await this.attentionBudget.request(nowIso.slice(0, 10), `trigger:${triggerId}:${dedupeKey}`)
      if (attention.mode === 'digest') return audit(result('digest'))
    }
    const runId = id('run')
    trigger.runCount += 1
    trigger.lastTriggeredAtIso = nowIso
    trigger.lastRunId = runId
    if (trigger.runCount >= trigger.maxRuns) trigger.lifecycle = 'exhausted'
    await this.store.save()
    this.store.publish('trigger.fired', { triggerId, runId, dedupeKey })
    return audit(result('fire', runId))
  }

  /** Evaluate all persisted triggers for one of the four real signal classes. */
  async evaluateSignal(category: ProactiveTrigger['category'], eventPayload: Record<string, unknown>, nowIso = new Date().toISOString()): Promise<TriggerEvaluateResult[]> {
    this.store.assertWritable()
    const matching = [...this.store.triggers.values()].filter((trigger) => trigger.category === category)
    return Promise.all(matching.map((trigger) => this.evaluateEvent(trigger.triggerId, eventPayload, nowIso)))
  }

  async recordFailure(triggerId: string, nowIso: string): Promise<ProactiveTrigger> {
    const trigger = this.store.triggers.get(triggerId)
    if (!trigger) throw new Error('trigger_not_found')
    trigger.consecutiveFailures += 1
    if (trigger.consecutiveFailures > trigger.retryPolicy.maxRetries) trigger.lifecycle = 'error_backoff'
    trigger.lastTriggeredAtIso = nowIso
    await this.store.save()
    return { ...trigger }
  }

  async recordSuccess(triggerId: string): Promise<ProactiveTrigger> {
    const trigger = this.store.triggers.get(triggerId)
    if (!trigger) throw new Error('trigger_not_found')
    trigger.consecutiveFailures = 0
    if (trigger.lifecycle === 'error_backoff') trigger.lifecycle = 'enabled'
    await this.store.save()
    return { ...trigger }
  }

  async dryRun(triggerId: string, eventPayload: Record<string, unknown>, nowIso: string): Promise<TriggerEvaluateResult> {
    if (!this.store.triggers.has(triggerId)) throw new Error('trigger_not_found')
    // Evaluate against an in-memory clone. This keeps attention ledgers,
    // checkpoints, dedupe audits, quiet queues, and persisted state untouched.
    const isolated = new ProactiveStore(this.store.ownerRef)
    for (const [key, value] of this.store.triggers) isolated.triggers.set(key, structuredClone(value))
    for (const [key, value] of this.store.resolutions) isolated.resolutions.set(key, structuredClone(value))
    isolated.quietQueue.push(...structuredClone(this.store.quietQueue))
    const scheduler = new TriggerScheduler(isolated, this.attentionBudget ? new AttentionBudget(this.store.ownerRef, isolated, this.attentionBudget.limit) : undefined)
    return { ...(await scheduler.evaluateEvent(triggerId, { ...eventPayload, actionClass: 'observe' }, nowIso)), dryRun: true }
  }

  async flushQuietHours(nowIso: string): Promise<TriggerEvaluateResult[]> {
    const results: TriggerEvaluateResult[] = []
    for (const item of [...this.store.quietQueue]) {
      const trigger = this.store.triggers.get(item.triggerId)
      if (trigger && quietState(trigger, nowIso).quiet) continue
      const index = this.store.quietQueue.indexOf(item)
      if (index < 0) continue
      // Each evaluation saves its dequeue and decision together. Keep other waiting items durable.
      this.store.quietQueue.splice(index, 1)
      if (trigger) results.push(await this.evaluate(item.triggerId, item.eventPayload, nowIso, item.queuedAtIso))
      else await this.store.save()
    }
    return results
  }

  async listAudits(triggerId: string, limit = 100): Promise<TriggerRunAudit[]> {
    const audits = this.store.audits.filter((audit) => audit.triggerId === triggerId).slice(-limit)
    return audits.filter((audit): audit is TriggerRunAudit =>
      typeof audit.auditId === 'string' && typeof audit.triggerId === 'string' && typeof audit.dedupeKey === 'string' &&
      (audit.decision === 'fire' || audit.decision === 'deduped' || audit.decision === 'quiet_dropped' || audit.decision === 'quiet_queued' ||
        audit.decision === 'exhausted' || audit.decision === 'paused' || audit.decision === 'backoff_waiting' || audit.decision === 'digest') &&
      (audit.runId === null || typeof audit.runId === 'string') && typeof audit.timestampIso === 'string',
    )
  }
}
