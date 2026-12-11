import { AsyncLocalStorage } from 'node:async_hooks'
import type { ControlPlane, Event } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { registerBuiltinHooks } from '../hooks/builtin.js'
import { HookRegistry } from '../hooks/registry.js'
import { type AgentEventBus, missing, type Delivery } from './bus.js'
import { EventTriggerRouter } from './router.js'
import { triggerDispatcherFor } from './dispatcher.js'

export function assertWritable(control: ControlPlane, owner: string) {
  control.assertWritable()
  if (control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Unlock before accessing event automation.')
}

export function createEventRuntime(control: ControlPlane, bus: AgentEventBus, durable: boolean) {
  const hooks = new HookRegistry(audit => bus.recordAudit(audit))
  registerBuiltinHooks(hooks, async (ctx, output) => {
    const ref = control.runEvents.putBlob(ctx.owner_ref, ctx.correlation_id, { kind: 'hook_output', output })
    await control.runEvents.settle()
    return ref
  })
  const cause = new AsyncLocalStorage<Delivery>()
  const router = new EventTriggerRouter(bus, (job, prompt) => cause.run(job, async () => {
    const { event, rule } = job, owner = event.owner_ref
    assertWritable(control, owner)
    const ctx = { owner_ref: owner, correlation_id: event.correlation_id, tool: rule.action,
      risk_tier: job.event.payload.risk_tier === 3 || job.event.payload.tier === 3 ? 3 as const : rule.risk_tier, args: { target: rule.target_ref, prompt }, approved: job.approved }
    let spawned: { run_ref: string } | undefined
    let invoked = false
    const result = await hooks.runTool(ctx, async () => {
      invoked = true
      const key = job.bucket_key ?? JSON.stringify(['trigger', rule.rule_id, event.event_id])
      if (rule.trigger && rule.action === 'wake_bot') {
        const bot = control.store.bots.get(rule.target_ref)
        if (!bot || bot.owner_ref !== owner || bot.archived_at) throw missing()
        triggerDispatcherFor(control).budgets.assertAllowed(owner, { bot_ref: bot.bot_ref })
        const goal = control.createGoal(owner, { title: rule.name, success_criteria: prompt }, key)
        const run = await control.startRun(owner, goal, 'lead', 'schedule', JSON.stringify([owner, key]), {
          bot_ref: bot.bot_ref, runtime_ref: bot.runtime_ref ?? control.defaultRuntimeRef,
          dispatched_by: { kind: 'schedule', ref: rule.rule_id }, spawned_by: 'control_plane', brief: prompt,
          tags: ['trigger:' + rule.rule_id, 'causation:' + event.event_id, 'correlation:' + event.correlation_id],
        })
        if (run.status === 'unknown' || run.status === 'reconcile_required') throw new ControlPlaneApiError(409, 'reconcile_required', 'Run requires reconciliation.', false, 'reconcile', undefined, { run_ref: run.ref })
        if (run.status === 'permission_denied' || run.status === 'failed') {
          throw new ControlPlaneApiError(409, run.status, 'Trigger run did not start successfully.', false, 'inspect_status', undefined, { run_ref: run.ref })
        }
        spawned = { run_ref: run.ref }
        return spawned
      }
      if (rule.action === 'wake_bot') return { message_ref: control.sendBotMessage(owner, rule.target_ref, { body: prompt }, key).message.message_ref }
      if (rule.action === 'create_task') {
        const assignee = rule.target_ref === 'me' ? { kind: 'me' as const } : { kind: 'bot' as const, ref: rule.target_ref }
        return { todo_ref: control.todos.create(owner, { title: prompt.slice(0, 200), body: prompt, assignee }, key).todo.todo_ref }
      }
      const plan = await control.plans.execute(owner, rule.target_ref)
      if (!['executing', 'completed', 'reconciling'].includes(plan.status)) throw new ControlPlaneApiError(409, 'plan_not_executable', 'Target plan is not executable.')
      if (plan.status === 'reconciling') throw new ControlPlaneApiError(409, 'reconcile_required', 'Plan requires reconciliation.')
      return { plan_ref: plan.plan_ref, status: plan.status }
    })
    if (result.decision !== 'continue') throw new ControlPlaneApiError(invoked ? 500 : 403, result.reason, 'Trigger stopped by lifecycle guard.', false, 'inspect_status', undefined, { no_effect: !invoked })
    return spawned
  }), Date.now, {
    measure(owner, probe) {
      return [...control.store.runs.values()].filter(run => run.owner_ref === owner && (probe.metric === 'unknown_runs'
        ? run.status === 'unknown' || run.status === 'reconcile_required' : run.queue_state === 'queued')).length
    },
    uncertain(owner, ref) {
      const run = control.store.runs.get(ref)
      return run?.owner_ref === owner && (run.status === 'unknown' || run.status === 'reconcile_required')
    },
    canDispatch: owner => !control.store.deviceLocked.get(owner) && !control.store.killSwitches.runtime && !control.store.killSwitches.writer && !control.store.killSwitches.surface,
  })
  // Control-plane subscribers are synchronous. Preserve emission order and the causal context across the durable append.
  const ready = durable ? router.recover() : Promise.resolve()
  // Keep the rejection observable by callers even when startup precedes the first API request.
  void ready.catch(() => console.error('Agent event recovery failed'))
  let tail = ready
  const ingest = (e: Event) => {
    const parent = cause.getStore()
    const owner = e.correlation.owner_ref ?? control.store.goals.get(e.correlation.goal_ref)?.owner_ref
    if (!owner) return
    const linked = parent?.event.owner_ref === owner ? parent : undefined
    const payload: Record<string, string | number | boolean> = { aggregate_ref: e.aggregate_ref }
    // Legacy events may contain raw prompts, stream deltas or credentials. Bridge routing metadata only.
    for (const key of ['status', 'kind', 'risk_tier', 'revision', 'run_ref', 'goal_ref', 'bot_ref', 'team_ref', 'severity']) {
      const v = e.data[key] ?? e.correlation[key]
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string' && /^[\w.:-]{1,160}$/.test(v)) payload[key] = v
    }
    const input = { event_id: e.event_id, topic: e.event_type, source: e.source, owner_ref: owner, occurred_at: e.occurred_at,
      correlation_id: linked?.event.correlation_id ?? e.correlation.correlation_id ?? e.correlation.run_ref ?? e.aggregate_ref,
      causation_id: linked?.event.event_id ?? e.correlation.causation_id, idempotency_key: e.event_id, payload }
    const append = () => bus.publish(input, linked ? [...(linked.ancestors ?? []), linked.rule.rule_id] : [])
    // A retry uses the same event identity even when commit acknowledgement was lost.
    tail = tail.then(() => ready.then(() => append().catch(append))).then(() => {}, () => { console.error('Agent event ingestion failed for event', e.event_id) })
  }
  control.store.subscribers.add(ingest)
  return { bus, hooks, router, ready, async settle() {
    let prior: Promise<void>
    do { prior = tail; await prior; await router.settle() } while (prior !== tail)
  }, stop() { control.store.subscribers.delete(ingest); router.stop() } }
}
