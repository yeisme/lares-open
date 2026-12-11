import { watchersFor } from '../watchers/service.js'
import type { ControlPlane } from '../core.js'
import type { AssistantDb } from '../db/client.js'
import { residentFor } from '../resident/service.js'
import { RoutineService } from '../routines/service.js'
import { BudgetService } from '../routines/budgets.js'
import { StagedService } from '../routines/orchestrator.js'
import { TriggerScheduler } from '../proactive/trigger-scheduler.js'
import { executionBridge, queuedProactiveStores } from '../proactive/http-routes.js'
import type { ProactiveStore } from '../proactive/store.js'
import { AgentEventBus } from './bus.js'
import { createEventRuntime } from './runtime.js'

export type SchedulerHandle = { stop(): Promise<void>; readonly running: boolean }
type Schedule = { interval: number; reconcile: number; tickAt: number; reconcileAt: number; handle: SchedulerHandle }

/** One execution host per control plane. Only this clock wakes deferred work.
 * Immediate event admission and durable claims are serialized by the event bus's owner row. */
export class TriggerDispatcher {
  readonly routines: RoutineService
  readonly budgets: BudgetService
  readonly staged: StagedService
  private bus?: AgentEventBus
  private runtime?: ReturnType<typeof createEventRuntime>
  private readonly proactiveSchedulers = new WeakMap<ProactiveStore, TriggerScheduler>()
  private readonly schedules = new Map<string, Schedule>()
  private timer?: ReturnType<typeof setTimeout>
  private active?: Promise<void>

  constructor(private control: ControlPlane) {
    this.routines = new RoutineService(control)
    this.budgets = new BudgetService(control)
    this.staged = new StagedService(control)
  }

  get durable() { return !!this.bus }
  async attach(db: AssistantDb) {
    if (this.runtime) throw new Error('Attach event persistence before starting the dispatcher.')
    this.bus = await AgentEventBus.open(db)
  }
  get events() {
    if (!this.bus && this.control.runtime.persistence !== 'memory') throw new Error('Agent event persistence is unavailable.')
    return this.runtime ??= createEventRuntime(this.control, this.bus ?? new AgentEventBus(), this.durable)
  }

  proactive(store: ProactiveStore) {
    let scheduler = this.proactiveSchedulers.get(store)
    if (!scheduler) {
      scheduler = new TriggerScheduler(store, undefined, executionBridge(this.control, store.ownerRef))
      this.proactiveSchedulers.set(store, scheduler)
    }
    return scheduler
  }

  async tick(owner: string, time = Date.now()) {
    if (this.control.store.killSwitches.runtime) return
    await this.control.tick(owner)
    this.budgets.tick(owner)
    await residentFor(this.control).tick(owner)
    await this.staged.sweep(owner)
    await this.routines.tick(owner, time)
    await watchersFor(this.control).tickDue(owner, time)
    await this.control.drainQueuedRuns(owner)
  }

  private async scan(time: number) {
    await this.events.ready
    const owners = new Set([...this.schedules.keys(), ...await this.events.bus.owners()])
    for (const owner of owners) {
      if (this.control.store.deviceLocked.get(owner) || this.control.store.killSwitches.writer || this.control.store.killSwitches.surface) continue
      await this.events.router.scan(owner, time)
    }
    for (const store of queuedProactiveStores(this.control)) {
      if (this.control.store.deviceLocked.get(store.ownerRef) || this.control.store.killSwitches.writer || this.control.store.killSwitches.surface) continue
      await this.proactive(store).flushQuietHours(new Date(time).toISOString())
    }
  }

  private async cycle() {
    const time = Date.now()
    let scan = false
    for (const [owner, schedule] of this.schedules) {
      if (time >= schedule.tickAt) {
        schedule.tickAt = time + schedule.interval
        scan = true
        await this.tick(owner, time)
      }
      if (time >= schedule.reconcileAt) {
        schedule.reconcileAt = time + schedule.reconcile
        if (!this.control.store.killSwitches.runtime) {
          for (const run of this.control.store.runs.values()) {
            if (run.owner_ref === owner && (run.status === 'unknown' || run.status === 'reconcile_required')) await this.control.reconcile(owner, run.ref)
          }
        }
      }
    }
    if (scan && !this.control.store.killSwitches.runtime) await this.scan(time)
  }

  private arm() {
    if (this.timer) clearTimeout(this.timer)
    if (this.active || !this.schedules.size) return
    const due = Math.min(...Array.from(this.schedules.values(), s => Math.min(s.tickAt, s.reconcileAt)))
    this.timer = setTimeout(() => {
      this.active = this.cycle().catch(error => console.error('Trigger dispatcher tick failed', error)).finally(() => {
        this.active = undefined
        this.arm()
      })
    }, Math.max(0, due - Date.now()))
    this.timer.unref()
  }

  start(owner: string, options: { intervalMs?: number; reconcileMs?: number } = {}): SchedulerHandle {
    const prior = this.schedules.get(owner)
    if (prior) return prior.handle
    const interval = options.intervalMs ?? Number(process.env.PA_SCHEDULER_INTERVAL_MS ?? 30_000)
    const reconcile = options.reconcileMs ?? Number(process.env.PA_RECONCILE_INTERVAL_MS ?? 15_000)
    if (![interval, reconcile].every(ms => Number.isFinite(ms) && ms >= 1)) throw new Error('Invalid scheduler interval.')
    let running = true
    const handle = {
      get running() { return running },
      stop: async () => {
        if (running) { running = false; this.schedules.delete(owner); this.arm() }
        await this.active
      },
    }
    this.schedules.set(owner, { interval, reconcile, tickAt: Date.now(), reconcileAt: Date.now() + reconcile, handle })
    this.arm()
    return handle
  }
}

const dispatchers = new WeakMap<ControlPlane, TriggerDispatcher>()
export function triggerDispatcherFor(control: ControlPlane): TriggerDispatcher {
  let host = dispatchers.get(control)
  if (!host) { host = new TriggerDispatcher(control); dispatchers.set(control, host) }
  return host
}
