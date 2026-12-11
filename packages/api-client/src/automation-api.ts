import { AgentEventEnvelopeSchema, EventTriggerRuleSchema, type AgentEventEnvelope, type DeadLetterEntry, type EventTriggerRule } from '@pa/contracts'
import { ResultHttpTransport, type TransportResult } from './transport-result'

export type AutomationTriggerSource =
  | { kind: 'domain_event' | 'webhook' }
  | { kind: 'cron'; expr: string; timezone: string }
  | { kind: 'once'; at: string }

export interface AutomationRuleOptions {
  trigger?: AutomationTriggerSource
  execution_mode?: 'no_agent' | 'agent_run'
  quiet_policy?: 'drop' | 'queue_until_end' | 'urgent_hard_stop_only'
  retry_policy?: { max_retries: number; backoff_sec: number }
  probe?: { metric: 'unknown_runs' | 'queued_runs'; threshold: number }
}
export type AutomationRule = EventTriggerRule & AutomationRuleOptions & { next_fire_at?: string }
export type AutomationRuleInput = Partial<EventTriggerRule> & AutomationRuleOptions & Pick<EventTriggerRule, 'name' | 'target_ref' | 'action'>
export type AutomationEventSample = Pick<AgentEventEnvelope, 'topic' | 'source' | 'payload'> & Partial<AgentEventEnvelope>
export interface AutomationDryRun {
  rule_id: string
  matched: boolean
  matched_topic: boolean
  matched_filters: boolean
  dedupe_blocked: boolean
  quiet_hours_queued: boolean
  approval_required: boolean
  evaluated_at: string
}
export interface AutomationKernelRun {
  run_id: string
  status: string
  title: string
  updated_at: string
  checkpoints: Record<string, unknown>[]
  hook_audits: Record<string, unknown>[]
  guard: Record<string, unknown>
}

type Result<T> = Promise<TransportResult<T>>
type ResumeReceipt = { ok: true; run_id: string; checkpoint_id: string }
type ForkReceipt = { ok: true; forked_run_id: string; source_checkpoint_id: string }
type BudgetReceipt = { ok: true; guard?: Record<string, unknown> }

export interface AutomationTransport {
  listTriggerRules(signal?: AbortSignal): Result<AutomationRule[]>
  getTriggerRule(id: string, signal?: AbortSignal): Result<AutomationRule>
  createTriggerRule(input: AutomationRuleInput): Result<AutomationRule>
  updateTriggerRule(id: string, patch: Partial<AutomationRuleInput>): Result<AutomationRule>
  deleteTriggerRule(id: string): Result<void>
  dryRunTriggerRule(id: string, event: AutomationEventSample, draft?: Partial<AutomationRuleInput>): Result<AutomationDryRun>
  listRecentEvents(signal?: AbortSignal): Result<AgentEventEnvelope[]>
  listDeadLetters(signal?: AbortSignal): Result<DeadLetterEntry[]>
  replayDeadLetter(id: string): Result<DeadLetterEntry>
  /** @deprecated Unmounted route on server (`/v1/kernel/runs`). Kept until legacy apps/web callers migrate to `/v1/runs/:run/checkpoints`. */
  listKernelRuns(signal?: AbortSignal): Result<AutomationKernelRun[]>
  resumeFromCheckpoint(run: string, checkpoint: string): Result<ResumeReceipt>
  forkFromCheckpoint(run: string, checkpoint: string, idempotencyKey?: string): Result<ForkReceipt>
  /** @deprecated Unmounted route on server (`/v1/runs/:run/guard/override`). Kept until legacy apps/web callers migrate to `/v1/runs/:run/guard-status` & `/v1/budgets/:kind/:ref`. */
  overrideGuardBudget(run: string, extraTokens: number, extraSteps?: number): Result<BudgetReceipt>
}

// Adapt the wire envelopes before returning data. A missing list or receipt is an invalid response.
function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected object')
  return raw as Record<string, unknown>
}
function string(raw: unknown): string {
  if (typeof raw !== 'string') throw Error('Expected string')
  return raw
}
function number(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) throw Error('Expected number')
  return raw
}
function bool(raw: unknown): boolean {
  if (typeof raw !== 'boolean') throw Error('Expected boolean')
  return raw
}
function oneOf<T extends string>(raw: unknown, ...values: T[]): T {
  const match = values.find(value => value === raw)
  if (match === undefined) throw Error('Unexpected value')
  return match
}
function list<T>(raw: unknown, read: (item: unknown) => T): T[] {
  if (!Array.isArray(raw)) throw Error('Expected array')
  return raw.map(read)
}
function schema<T>(read: (raw: unknown) => T) {
  return { safeParse(raw: unknown): { success: true; data: T } | { success: false } {
    try { return { success: true as const, data: read(raw) } } catch { return { success: false as const } }
  } }
}
function readRule(raw: unknown): AutomationRule {
  const r = object(raw)
  const rule: AutomationRule = EventTriggerRuleSchema.strip().parse(r)
  if (r.trigger !== undefined) {
    const src = object(r.trigger)
    const kind = oneOf(src.kind, 'cron', 'once', 'domain_event', 'webhook')
    if (kind === 'cron') rule.trigger = { kind, expr: string(src.expr), timezone: string(src.timezone) }
    else if (kind === 'once') rule.trigger = { kind, at: string(src.at) }
    else rule.trigger = { kind }
  }
  if (r.execution_mode !== undefined) rule.execution_mode = oneOf(r.execution_mode, 'no_agent', 'agent_run')
  if (r.quiet_policy !== undefined) rule.quiet_policy = oneOf(r.quiet_policy, 'drop', 'queue_until_end', 'urgent_hard_stop_only')
  if (r.retry_policy !== undefined) {
    const p = object(r.retry_policy)
    rule.retry_policy = { max_retries: number(p.max_retries), backoff_sec: number(p.backoff_sec) }
  }
  if (r.probe !== undefined) {
    const p = object(r.probe)
    rule.probe = { metric: oneOf(p.metric, 'unknown_runs', 'queued_runs'), threshold: number(p.threshold) }
  }
  if (r.next_fire_at !== undefined) rule.next_fire_at = string(r.next_fire_at)
  return rule
}
function readDead(raw: unknown): DeadLetterEntry {
  const r = object(raw)
  return {
    dlq_id: string(r.dlq_id), event_id: string(r.event_id), rule_id: string(r.rule_id), topic: string(r.topic),
    owner_ref: string(r.owner_ref), correlation_id: string(r.correlation_id), source: string(r.source),
    payload: AgentEventEnvelopeSchema.shape.payload.parse(r.payload), attempts: number(r.attempts),
    failed_at: string(r.failed_at), error_code: string(r.error_code), status: oneOf(r.status, 'pending', 'replaying', 'replayed', 'reconcile_required'),
  }
}
function receipt(raw: unknown) {
  const r = object(raw)
  if (r.ok !== true) throw Error('Expected confirmed receipt')
  return r
}

const triggers = '/v1/events/triggers'
const resource = (id: string) => triggers + '/' + encodeURIComponent(id)
const checkpointPath = (run: string, checkpoint: string) => '/v1/runs/' + encodeURIComponent(run) + '/checkpoints/' + encodeURIComponent(checkpoint)
export class HttpAutomationTransport extends ResultHttpTransport implements AutomationTransport {
  listTriggerRules(signal?: AbortSignal) {
    return this.request(triggers, schema(raw => list(object(raw).items, readRule)), { signal })
  }
  getTriggerRule(id: string, signal?: AbortSignal) { return this.request(resource(id), schema(readRule), { signal }) }
  createTriggerRule(input: AutomationRuleInput) { return this.request(triggers, schema(readRule), { method: 'POST', body: input }) }
  updateTriggerRule(id: string, patch: Partial<AutomationRuleInput>) { return this.request(resource(id), schema(readRule), { method: 'PATCH', body: patch }) }
  deleteTriggerRule(id: string) {
    return this.request(resource(id), schema(raw => { if (raw !== undefined) throw Error('Expected empty deletion response') }), { method: 'DELETE' })
  }
  dryRunTriggerRule(id: string, event: AutomationEventSample, draft?: Partial<AutomationRuleInput>) {
    return this.request(resource(id) + '/dry-run', schema(raw => {
      const r = object(raw)
      return { rule_id: string(r.rule_id), matched: bool(r.matched), matched_topic: bool(r.matched_topic),
        matched_filters: bool(r.matched_filters), dedupe_blocked: bool(r.dedupe_blocked), quiet_hours_queued: bool(r.quiet_hours_queued),
        approval_required: bool(r.approval_required), evaluated_at: string(r.evaluated_at) }
    }), { method: 'POST', body: { event, draft } })
  }
  listRecentEvents(signal?: AbortSignal) {
    return this.request('/v1/events', schema(raw => AgentEventEnvelopeSchema.array().parse(object(raw).events)), { signal })
  }
  listDeadLetters(signal?: AbortSignal) {
    return this.request('/v1/events/dlq', schema(raw => list(object(raw).items, readDead)), { signal })
  }
  replayDeadLetter(id: string) {
    return this.request('/v1/events/dlq/' + encodeURIComponent(id) + '/replay', schema(raw => readDead(object(raw).entry)), { method: 'POST' })
  }
  listKernelRuns(signal?: AbortSignal) {
    return this.request('/v1/kernel/runs', schema(raw => list(Array.isArray(raw) ? raw : object(raw).runs ?? object(raw).items, item => {
      const r = object(item)
      return { ...r, run_id: string(r.run_id), status: string(r.status), title: string(r.title), updated_at: string(r.updated_at),
        checkpoints: list(r.checkpoints, object), hook_audits: list(r.hook_audits, object), guard: object(r.guard) }
    })), { signal })
  }
  resumeFromCheckpoint(run: string, checkpoint: string) {
    return this.request(checkpointPath(run, checkpoint) + '/resume', schema(raw => {
      const r = receipt(raw)
      return { ...r, ok: true as const, run_id: string(r.run_id), checkpoint_id: string(r.checkpoint_id) }
    }), { method: 'POST' })
  }
  forkFromCheckpoint(run: string, checkpoint: string, idempotencyKey?: string) {
    return this.request(checkpointPath(run, checkpoint) + '/fork', schema(raw => {
      const r = receipt(raw)
      return { ...r, ok: true as const, forked_run_id: string(r.forked_run_id), source_checkpoint_id: string(r.source_checkpoint_id) }
    }), { method: 'POST', idempotencyKey })
  }
  overrideGuardBudget(run: string, extraTokens: number, extraSteps = 10) {
    return this.request('/v1/runs/' + encodeURIComponent(run) + '/guard/override', schema(raw => {
      const r = receipt(raw)
      return { ok: true as const, ...(r.guard === undefined ? {} : { guard: object(r.guard) }) }
    }), { method: 'POST', body: { extra_tokens: extraTokens, extra_steps: extraSteps } })
  }
}
export function createAutomationTransport(options: { baseUrl?: string; fetch?: typeof fetch } = {}): AutomationTransport {
  return new HttpAutomationTransport(options.baseUrl, options.fetch)
}
