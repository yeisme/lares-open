import type { ControlPlane } from '../core.js'
import { triggerDispatcherFor, type SchedulerHandle } from '../events/dispatcher.js'

export { TriggerDispatcher, triggerDispatcherFor, type SchedulerHandle } from '../events/dispatcher.js'

export function startScheduler(control: ControlPlane, owner: string, options: { intervalMs?: number; reconcileMs?: number } = {}): SchedulerHandle {
  return triggerDispatcherFor(control).start(owner, options)
}
