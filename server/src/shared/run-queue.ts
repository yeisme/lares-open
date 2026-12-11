import type { Run, RunStatus } from '../core.js';

/** Run 队列语义的唯一来源：活动 = 仍占用预算/并发；排队 = 已受理未被 worker 领取。 */
export const ACTIVE_RUN_STATUSES = new Set<RunStatus>(['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required']);
export const QUEUED_RUN_STATUSES = new Set<RunStatus>(['accepted']);
export const asyncWorkerEnabled = () => process.env.PA_ASYNC_WORKER === 'true';

export function isQueuedRun(run: Run) {
  return run.queue_state === 'queued' || (run.queue_state === undefined && QUEUED_RUN_STATUSES.has(run.status));
}

export function isActiveRun(run: Run) {
  return ACTIVE_RUN_STATUSES.has(run.status) && !isQueuedRun(run);
}
