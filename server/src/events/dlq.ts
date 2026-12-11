import { ControlPlaneApiError } from '../errors.js'
import { AgentEventBus, missing, type Delivery, type RoutingState } from './bus.js'

export class DeadLetterQueue {
  constructor(private bus: AgentEventBus, private uncertain?: (owner: string, ref: string) => boolean) {}

  static fail(state: RoutingState, job: Delivery, code: string, unknown = false, failedRun?: string) {
    const prior = state.dlq.find(d => d.dlq_id === job.dlq_id)
    const { event_id, topic, source, correlation_id, owner_ref, payload } = job.event
    const receipt = job.bucket_key ? state.buckets?.[job.bucket_key] : undefined
    if (receipt) receipt.decision = 'dead_letter'
    const runRef = failedRun ?? receipt?.run_ref ?? (typeof payload.run_ref === 'string' ? payload.run_ref : undefined)
    const entry: RoutingState['dlq'][number] = {
      dlq_id: prior?.dlq_id ?? crypto.randomUUID(), rule_id: job.rule.rule_id, event_id, topic, source,
      correlation_id, owner_ref, payload, ...(job.bucket_key && { bucket_key: job.bucket_key }), ...(runRef && { run_ref: runRef }), attempts: job.attempts, error_code: code,
      status: unknown ? 'reconcile_required' : 'pending', failed_at: new Date().toISOString(),
    }
    if (prior) Object.assign(prior, entry)
    else state.dlq.push(entry)
    state.jobs = state.jobs.filter(j => j.id !== job.id)
  }
  async list(owner: string) { return (await this.bus.state(owner)).dlq }

  async replay(owner: string, id: string) {
    const entry = await this.bus.change(owner, async (state, tx) => {
      const item = state.dlq.find(d => d.dlq_id === id)
      if (!item) throw missing()
      const runRef = item.run_ref ?? (typeof item.payload.run_ref === 'string' ? item.payload.run_ref : item.correlation_id)
      if (item.status === 'reconcile_required' || this.uncertain?.(owner, runRef)) throw new ControlPlaneApiError(409, 'reconcile_required', 'Delivery outcome requires reconciliation.')
      if (item.status !== 'pending') return item
      const rule = state.rules.find(r => r.rule_id === item.rule_id && r.enabled)
      if (!rule) throw new ControlPlaneApiError(409, 'rule_unavailable', 'Enable the original trigger before replay.')
      const event = await this.bus.eventById(owner, item.event_id, tx)
      if (!event) throw missing()
      state.jobs.push({ id: crypto.randomUUID(), event, rule, bucket_key: item.bucket_key, dlq_id: id, attempts: item.attempts, status: 'queued' })
      item.status = 'replaying'
      return item
    })
    this.bus.wake?.(owner)
    return entry
  }
}
