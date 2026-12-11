import { EventTriggerRuleSchema, type EventTriggerRule } from '../../../packages/contracts/src/agent-events.js'
import { validateSchedulable, type SchedulableTrigger } from '../routines/cron.js'
import { invalid } from './bus.js'

type Source = SchedulableTrigger | { kind: 'webhook' | 'domain_event' }
export type DispatchRule = EventTriggerRule & {
  trigger?: Source
  execution_mode?: 'no_agent' | 'agent_run'
  probe?: { metric: 'unknown_runs' | 'queued_runs'; threshold: number }
  quiet_policy?: 'drop' | 'queue_until_end' | 'urgent_hard_stop_only'
  retry_policy?: { max_retries: number; backoff_sec: number }
  next_fire_at?: string
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Expected a trigger configuration object.')
  return input as Record<string, unknown>
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw invalid('Invalid trigger policy limit.')
  return value
}

function parseSource(input: unknown): Source {
  const { kind, expr, timezone, at } = record(input)
  if (kind === 'webhook' || kind === 'domain_event') return { kind }
  let source: SchedulableTrigger
  if (kind === 'cron' && typeof expr === 'string' && typeof timezone === 'string') source = { kind, expr, timezone }
  else if (kind === 'once' && typeof at === 'string') source = { kind, at }
  else throw invalid('Invalid trigger source.')
  try { validateSchedulable(source) } catch (error) { throw invalid(String(error)) }
  return source
}

export function parseDispatchRule(input: unknown): DispatchRule {
  const { trigger, execution_mode, probe, quiet_policy, retry_policy, ...legacy } = record(input)
  const source = trigger === undefined ? undefined : parseSource(trigger)
  if (source && source.kind !== 'domain_event') legacy.topic_pattern ??= 'trigger.' + source.kind
  const parsed = EventTriggerRuleSchema.safeParse(legacy)
  if (!parsed.success) throw invalid('Invalid trigger field: ' + parsed.error.issues[0].path.join('.'))
  const rule: DispatchRule = parsed.data
  if (source) rule.trigger = source
  if (execution_mode !== undefined) {
    if (execution_mode !== 'agent_run' && execution_mode !== 'no_agent') throw invalid('Invalid execution_mode.')
    rule.execution_mode = execution_mode
    rule.trigger ??= { kind: 'domain_event' }
  }
  if (execution_mode === 'no_agent') {
    if (rule.action !== 'wake_bot') throw invalid('A probe requires a bot target for threshold alerts.')
    const config = record(probe)
    if (config.metric !== 'unknown_runs' && config.metric !== 'queued_runs') throw invalid('Unknown deterministic probe metric.')
    rule.probe = { metric: config.metric, threshold: integer(config.threshold, 0, Number.MAX_SAFE_INTEGER) }
  } else if (probe !== undefined) throw invalid('A probe requires no_agent mode.')
  if (quiet_policy !== undefined) {
    if (quiet_policy !== 'drop' && quiet_policy !== 'queue_until_end' && quiet_policy !== 'urgent_hard_stop_only') throw invalid('Invalid quiet policy.')
    rule.quiet_policy = quiet_policy
  }
  if (retry_policy !== undefined) {
    const retry = record(retry_policy)
    rule.retry_policy = { max_retries: integer(retry.max_retries, 0, 16), backoff_sec: integer(retry.backoff_sec, 1, 86400) }
  }
  return rule
}

export function bucketKey(rule: DispatchRule, instant: number): string {
  const width = Math.max(1, rule.dedupe_window_sec) * 1000
  const bucket = rule.trigger?.kind === 'cron' || rule.trigger?.kind === 'once' ? instant : Math.floor(instant / width) * width
  return rule.rule_id + ':' + new Date(bucket).toISOString()
}
