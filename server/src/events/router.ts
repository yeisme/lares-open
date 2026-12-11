import { isDeepStrictEqual } from 'node:util'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { AgentEventEnvelopeSchema, isAgentEventField, type EventTriggerRule, type AgentEventEnvelope } from '../../../packages/contracts/src/agent-events.js'
import { ControlPlaneApiError } from '../errors.js'
import { AgentEventBus, invalid, missing, type Delivery } from './bus.js'
import { DeadLetterQueue } from './dlq.js'
import { bucketKey, parseDispatchRule, type DispatchRule } from './trigger-rule.js'
import { nextFireMs } from '../routines/cron.js'
import type { RoutingState } from './bus.js'

/** Each DP row consumes one pattern segment; ** may consume zero or more topic segments. */
export function matchesTopic(pattern: string, topic: string): boolean {
  const parts = topic.split('.')
  let previous = Array.from({ length: parts.length + 1 }, (_, i) => i === 0)
  for (const token of pattern.split('.')) {
    const next: boolean[] = [token === '**' && previous[0]]
    for (let i = 1; i <= parts.length; i++) {
      next.push(token === '**' ? previous[i] || next[i - 1] : previous[i - 1] && (token === '*' || token === parts[i - 1]))
    }
    previous = next
  }
  return previous[parts.length]
}
function field(event: AgentEventEnvelope, path: string): unknown {
  if (!isAgentEventField(path)) throw invalid('Unsupported event field.')
  let value: unknown = event
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}
function matchesFilters(rule: EventTriggerRule, event: AgentEventEnvelope) {
  return rule.filter_expr.every(condition => {
    const actual = field(event, condition.field), expected = condition.value
    if (actual === undefined) return false
    switch (condition.op) {
      case 'exists': return actual !== null
      case 'eq': return actual === expected
      case 'neq': return actual !== expected
      case 'contains': return Array.isArray(actual) ? actual.includes(expected) : typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)
      case 'starts_with': return typeof actual === 'string' && typeof expected === 'string' && actual.startsWith(expected)
      case 'gt': return typeof actual === 'number' && typeof expected === 'number' && actual > expected
      case 'lt': return typeof actual === 'number' && typeof expected === 'number' && actual < expected
    }
  })
}
function template(text: string, event?: AgentEventEnvelope): string {
  const result = text.replace(/\{\{(?:event[.])?([^{}]+)\}\}|\{([^{}]+)\}/g, (_, a, b) => {
    const path = a ?? b
    if (!isAgentEventField(path)) throw invalid('Unsupported template field.')
    if (!event) return ''
    const v = field(event, path)
    if (v === undefined || typeof v === 'object') throw invalid('Template field is missing or not scalar.')
    return String(v)
  })
  return result
}
function quiet(rule: EventTriggerRule, time: number) {
  if (!rule.quiet_hours) return false
  const { start, end, timezone } = rule.quiet_hours
  const current = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(time)
  return start < end ? current >= start && current < end : current >= start || current < end
}
const approvalNeeded = (r: EventTriggerRule, e: AgentEventEnvelope) => e.payload.hard_stop === true || r.action === 'execute_plan' || r.risk_tier === 2 || e.payload.risk_tier === 2 || e.payload.tier === 2
export const approvalDigest = (job: Delivery) => createHash('sha256').update(JSON.stringify([job.id, job.event.event_id, job.rule.action, job.rule.target_ref, job.rule.prompt_template ?? ''])).digest('hex')

export class EventTriggerRouter {
  readonly dlq: DeadLetterQueue
  private pumps = new Map<string, Promise<void>>()
  private dirty = new Set<string>()
  private active = new Set<Promise<void>>()
  private stopped = false
  constructor(readonly bus: AgentEventBus,
    private deliver: (job: Delivery, prompt: string) => Promise<void | { run_ref: string }>,
    private now = Date.now,
    private ports: {
      canDispatch?: (owner: string) => boolean
      measure?: (owner: string, probe: NonNullable<DispatchRule['probe']>) => number
      uncertain?: (owner: string, ref: string) => boolean
    } = {},
  ) {
    this.dlq = new DeadLetterQueue(bus, ports.uncertain)
    bus.admit = (state, event, ancestors) => {
      for (const [key, expires] of Object.entries(state.dedupe)) if (expires <= this.now()) delete state.dedupe[key]
      const deliveries = []
      for (const rule of state.rules) {
        if (rule.trigger && rule.trigger.kind !== 'domain_event') continue
        if (ancestors.includes(rule.rule_id) || !this.matches(rule, event)) continue
        const decision = this.admit(state, rule, event, ancestors)
        deliveries.push({ rule_id: rule.rule_id, decision, ...(rule.trigger && { idempotency_key: bucketKey(rule, Date.parse(event.occurred_at)) }) })
      }
      return deliveries
    }
    bus.wake = owner => this.wake(owner)
  }

  private admit(state: RoutingState, rule: DispatchRule, event: AgentEventEnvelope, ancestors: string[]) {
    const job: Delivery = { id: crypto.randomUUID(), ancestors, event, rule: structuredClone(rule), attempts: 0, status: 'queued' }
    if (rule.trigger) {
      const key = bucketKey(rule, Date.parse(event.occurred_at))
      const buckets = state.buckets ??= {}
      if (buckets[key]) return 'deduped'
      job.bucket_key = key
      const decision = this.quietDecision(rule, event)
      buckets[key] = { rule_id: rule.rule_id, event_id: event.event_id, decision }
      if (decision === 'quiet_dropped') return decision
      state.jobs.push(job)
      return decision
    }
    try {
      const key = this.key(rule, event)
      if (state.dedupe[key] > this.now()) return 'deduped'
      if (rule.dedupe_window_sec) state.dedupe[key] = this.now() + 1000 * rule.dedupe_window_sec
      state.jobs.push(job)
    } catch { DeadLetterQueue.fail(state, job, 'invalid_dedupe_field'); return 'dead_letter' }
    return 'queued'
  }

  private quietDecision(rule: DispatchRule, event: AgentEventEnvelope) {
    if (!quiet(rule, this.now())) return 'queued'
    if (rule.quiet_policy === 'drop') return 'quiet_dropped'
    if (rule.quiet_policy === 'urgent_hard_stop_only') return event.payload.hard_stop === true ? 'queued' : 'quiet_dropped'
    return 'quiet_queued'
  }

  // Only the clock or the verified webhook ingress can address a non-domain rule.
  private async dispatchSource(state: RoutingState, tx: Parameters<AgentEventBus['append']>[1], owner: string,
    rule: DispatchRule, instant: number, payload: AgentEventEnvelope['payload']) {
    const key = bucketKey(rule, instant)
    if (state.buckets?.[key]) return { decision: 'deduped', idempotency_key: key }
    const { event } = await this.bus.append(state, tx, {
      owner_ref: owner, source: 'trigger_dispatcher', topic: 'trigger.' + rule.trigger!.kind,
      idempotency_key: crypto.randomUUID(), correlation_id: crypto.randomUUID(), occurred_at: new Date(instant).toISOString(), payload,
    }, [], false)
    const decision = this.matches(rule, event) ? this.admit(state, rule, event, []) : 'unmatched'
    return { decision, idempotency_key: key }
  }

  async scan(owner: string, time = this.now()) {
    const results = await this.bus.change(owner, async (state, tx) => {
      const results = []
      for (const rule of state.rules) {
        const trigger = rule.trigger
        if (!rule.enabled || !rule.next_fire_at || !trigger || (trigger.kind !== 'cron' && trigger.kind !== 'once')) continue
        const due = Date.parse(rule.next_fire_at)
        if (due > time) continue
        results.push(await this.dispatchSource(state, tx, owner, rule, due, {}))
        const next = nextFireMs(trigger, time)
        if (next === undefined) delete rule.next_fire_at
        else rule.next_fire_at = new Date(next).toISOString()
      }
      return results
    })
    this.wake(owner)
    return results
  }

  async rotateWebhookKey(owner: string, id: string) {
    return this.bus.change(owner, state => {
      if (!state.rules.some(rule => rule.rule_id === id && rule.trigger?.kind === 'webhook')) throw missing()
      const key = randomBytes(32).toString('hex')
      const keys = state.webhookKeys ??= {}
      keys['rule:' + id] = key
      return key
    })
  }

  async webhook(owner: string, id: string, timestamp: string, signature: string, body: string | Uint8Array) {
    const result = await this.bus.change(owner, async (state, tx) => {
      const key = state.webhookKeys?.['rule:' + id]
      const instant = Number(timestamp) * 1000
      const expected = createHmac('sha256', key ?? '').update(timestamp + '.').update(body).digest()
      if (!key || !/^\d{10}$/.test(timestamp) || Math.abs(this.now() - instant) > 300_000 ||
        !/^[0-9a-f]{64}$/.test(signature) || !timingSafeEqual(expected, Buffer.from(signature, 'hex'))) {
        throw new ControlPlaneApiError(401, 'invalid_signature', 'Invalid webhook signature or timestamp.')
      }
      const rule = state.rules.find(r => r.rule_id === id && r.enabled && r.trigger?.kind === 'webhook')
      if (!rule) throw missing()
      // Retain the signed delivery identity across edits to the rule's bucket width.
      const nonce = JSON.stringify([id, 'hmac', createHash('sha256').update(signature).digest('hex')])
      if (state.dedupe[nonce] > this.now()) return { decision: 'deduped', idempotency_key: bucketKey(rule, instant) }
      let payload
      try { payload = JSON.parse(typeof body === 'string' ? body : new TextDecoder('utf-8', { fatal: true }).decode(body)) } catch { throw invalid('Invalid webhook JSON.') }
      const parsed = AgentEventEnvelopeSchema.shape.payload.safeParse(payload)
      if (!parsed.success) throw invalid('Expected a JSON webhook payload object.')
      for (const [key, expires] of Object.entries(state.dedupe)) if (expires <= this.now()) delete state.dedupe[key]
      state.dedupe[nonce] = instant + 300_001
      return this.dispatchSource(state, tx, owner, rule, instant, parsed.data)
    })
    this.wake(owner)
    return result
  }

  private key(rule: EventTriggerRule, event: AgentEventEnvelope) { return JSON.stringify([rule.rule_id, template(rule.dedupe_key_template, event)]) }
  private matches(rule: EventTriggerRule, event: AgentEventEnvelope) {
    return rule.enabled && (!rule.source || rule.source === event.source) && matchesTopic(rule.topic_pattern, event.topic) && matchesFilters(rule, event)
  }
  parseRule(input: unknown): DispatchRule {
    const rule = parseDispatchRule(input)
    template(rule.dedupe_key_template)
    if (rule.prompt_template) template(rule.prompt_template)
    return rule
  }
  async save(owner: string, input: Record<string, unknown>, id?: string) {
    const rule = await this.bus.change(owner, state => {
      const ref = id ?? (typeof input.rule_id === 'string' ? input.rule_id.trim() : input.rule_id) ?? crypto.randomUUID()
      const current = state.rules.find(r => r.rule_id === ref)
      if (id && !current) throw missing()
      if (!id && current) throw new ControlPlaneApiError(409, 'rule_exists', 'Trigger already exists.')
      if (id && input.rule_id !== undefined && input.rule_id !== id) throw invalid('Rule identity cannot change.')
      const { next_fire_at, ...fields }: Partial<DispatchRule> = current ?? {}
      if (input.execution_mode === 'agent_run' && !Object.hasOwn(input, 'probe')) delete fields.probe
      if (input.trigger && current?.trigger && current.topic_pattern === 'trigger.' + current.trigger.kind && !Object.hasOwn(input, 'topic_pattern')) {
        delete fields.topic_pattern
      }
      const next = this.parseRule({ ...fields, ...input, rule_id: ref })
      const trigger = next.trigger
      if (next.enabled && trigger && (trigger.kind === 'cron' || trigger.kind === 'once')) {
        if (current?.enabled && isDeepStrictEqual(current.trigger, trigger)) next.next_fire_at = next_fire_at
        else {
          const due = nextFireMs(trigger, this.now())
          if (due === undefined) throw invalid('Schedule must have a future occurrence.')
          next.next_fire_at = new Date(due).toISOString()
        }
      }
      if (trigger?.kind !== 'webhook' && state.webhookKeys) delete state.webhookKeys['rule:' + ref]
      if (current) state.rules[state.rules.indexOf(current)] = next
      else state.rules.push(next)
      return next
    })
    this.wake(owner)
    return rule
  }
  async remove(owner: string, id: string) {
    await this.bus.change(owner, state => {
      if (!state.rules.some(r => r.rule_id === id)) throw missing()
      for (const job of state.jobs.filter(j => j.rule.rule_id === id && j.status !== 'running')) DeadLetterQueue.fail(state, job, 'rule_removed')
      if (state.webhookKeys) delete state.webhookKeys['rule:' + id]
      state.rules = state.rules.filter(r => r.rule_id !== id)
      for (const key of Object.keys(state.dedupe)) if (JSON.parse(key)[0] === id) delete state.dedupe[key]
    })
  }
  async dryRun(owner: string, rule: DispatchRule, event: AgentEventEnvelope) {
    const state = await this.bus.state(owner)
    const matched = this.matches(rule, event)
    return { rule_id: rule.rule_id, matched, matched_topic: matchesTopic(rule.topic_pattern, event.topic), matched_filters: matchesFilters(rule, event),
      dedupe_blocked: matched && (rule.trigger ? !!state.buckets?.[bucketKey(rule, Date.parse(event.occurred_at))] : state.dedupe[this.key(rule, event)] > this.now()),
      quiet_hours_queued: matched && this.quietDecision(rule, event) === 'quiet_queued',
      approval_required: matched && approvalNeeded(rule, event), evaluated_at: new Date(this.now()).toISOString() }
  }
  async decide(owner: string, id: string, digest: unknown, approved: boolean) {
    await this.bus.change(owner, state => {
      const job = state.jobs.find(j => j.id === id && j.status === 'awaiting_approval')
      if (!job) throw missing()
      if (digest !== approvalDigest(job)) throw new ControlPlaneApiError(409, 'approval_digest_mismatch', 'Refresh the approval preview.')
      if (approved) { job.approved = true; job.status = 'queued' }
      else {
        state.jobs = state.jobs.filter(j => j !== job)
        const receipt = job.bucket_key && state.buckets?.[job.bucket_key]
        if (receipt) receipt.decision = 'approval_denied'
      }
      if (!approved && job.dlq_id) state.dlq.find(d => d.dlq_id === job.dlq_id)!.status = 'pending'
    })
    this.wake(owner)
  }
  /** The control plane has one execution host. An interrupted dispatch must be reconciled. */
  async recover() {
    for (const owner of await this.bus.owners()) {
      await this.bus.change(owner, state => {
        for (const job of state.jobs.filter(j => j.status === 'running')) DeadLetterQueue.fail(state, job, 'interrupted_delivery', true)
      })
      this.wake(owner)
    }
  }
  wake(owner: string) {
    if (this.stopped) return
    this.dirty.add(owner)
    if (this.pumps.has(owner)) return
    const pump = this.pump(owner).catch(error => console.error('Trigger claim failed', error)).finally(() => {
      this.pumps.delete(owner)
      if (this.dirty.has(owner)) this.wake(owner)
    })
    this.pumps.set(owner, pump)
  }
  private async pump(owner: string) {
    while (!this.stopped && this.dirty.delete(owner)) {
      if (this.ports.canDispatch && !this.ports.canDispatch(owner)) return
      const claimed = await this.bus.change(owner, state => {
        const claimed: Delivery[] = []
        const running = new Map<string, number>()
        for (const job of state.jobs) if (job.status === 'running') running.set(job.rule.rule_id, (running.get(job.rule.rule_id) ?? 0) + 1)
        for (const job of state.jobs) {
          if (job.status !== 'queued') continue
          const current = state.rules.find(r => r.rule_id === job.rule.rule_id)
          if (!current?.enabled) continue
          if (job.dlq_id) {
            const dead = state.dlq.find(d => d.dlq_id === job.dlq_id)
            const ref = dead?.run_ref ?? (typeof job.event.payload.run_ref === 'string' ? job.event.payload.run_ref : job.event.correlation_id)
            if (this.ports.uncertain?.(owner, ref)) {
              DeadLetterQueue.fail(state, job, 'reconcile_required', true, ref)
              continue
            }
          }
          if (job.retry_at && job.retry_at > this.now()) continue
          const decision = this.quietDecision(current, job.event)
          const receipt = job.bucket_key ? state.buckets?.[job.bucket_key] : undefined
          if (decision !== 'queued') {
            if (receipt) receipt.decision = decision
            if (decision === 'quiet_dropped') {
              state.jobs = state.jobs.filter(j => j.id !== job.id)
              const prior = state.dlq.find(d => d.dlq_id === job.dlq_id)
              if (prior) prior.status = 'replayed'
            }
            continue
          }
          if (job.rule.execution_mode === 'no_agent' && job.rule.probe && receipt) {
            const observed = this.ports.measure?.(owner, job.rule.probe)
            if (observed === undefined || !Number.isFinite(observed)) {
              DeadLetterQueue.fail(state, job, 'probe_unavailable')
              continue
            }
            receipt.observed = observed
            if (observed <= job.rule.probe.threshold) {
              receipt.decision = 'probe_healthy'
              receipt.tokens_used = 0
              const prior = state.dlq.find(d => d.dlq_id === job.dlq_id)
              if (prior) prior.status = 'replayed'
              state.jobs = state.jobs.filter(j => j.id !== job.id)
              continue
            }
          }
          if (!job.approved && approvalNeeded(job.rule, job.event)) { job.status = 'awaiting_approval'; continue }
          const count = running.get(current.rule_id) ?? 0
          if (count >= current.max_concurrency) continue
          running.set(current.rule_id, count + 1)
          job.status = 'running'; job.attempts++; claimed.push(job)
        }
        return claimed
      })
      for (const job of claimed) {
        const flight = this.execute(owner, job).finally(() => { this.active.delete(flight); this.wake(owner) })
        this.active.add(flight)
        void flight.catch(() => {}) // A failed settlement stays running for reconciliation.
      }
    }
  }
  private async execute(owner: string, job: Delivery) {
    let code: string | undefined, unknown = false
    let result: { run_ref: string } | void = undefined
    let failedRun: string | undefined
    try { result = await this.deliver(job, template(job.rule.prompt_template ?? '{{topic}}', job.event)) }
    catch (error) {
      if (error instanceof ControlPlaneApiError && typeof error.details?.run_ref === 'string') failedRun = error.details.run_ref
      // Only explicit pre-effect rejections are safe to replay.
      const rejected = error instanceof ControlPlaneApiError && error.status < 500 && error.status !== 408 &&
        (error.details?.no_effect === true || ['rate_limited', 'not_found', 'invalid_argument', 'budget_exceeded', 'device_locked',
          'permission_denied', 'plan_not_executable', 'idempotency_conflict'].includes(error.code))
      unknown = !rejected
      code = unknown ? 'reconcile_required' : (error as ControlPlaneApiError).code
    }
    await this.bus.change(owner, state => {
      const claimed = state.jobs.find(j => j.id === job.id && j.status === 'running')
      if (!claimed) return
      const policy = job.rule.retry_policy
      if (code && !unknown && !job.dlq_id && policy && job.attempts <= policy.max_retries) {
        claimed.status = 'queued'
        claimed.retry_at = this.now() + policy.backoff_sec * 1000 * 2 ** (job.attempts - 1)
        return
      }
      if (code) DeadLetterQueue.fail(state, job, code, unknown, failedRun)
      else {
        state.jobs = state.jobs.filter(j => j.id !== job.id)
        const receipt = job.bucket_key ? state.buckets?.[job.bucket_key] : undefined
        if (receipt) {
          receipt.decision = 'delivered'
          if (result) receipt.run_ref = result.run_ref
        }
        const prior = state.dlq.find(d => d.dlq_id === job.dlq_id)
        if (prior) { prior.status = 'replayed'; prior.attempts = job.attempts }
      }
    })
  }
  async settle() {
    while (this.pumps.size || this.active.size) await Promise.all([...this.pumps.values(), ...this.active])
  }
  stop() { this.stopped = true }
}
