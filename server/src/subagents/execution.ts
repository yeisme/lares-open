import type { DelegatedRun } from './delegation.js';
import type { Store } from '../goals/store.js';
import type { Run } from '../runs/types.js';
import { beginExecution, evaluateExecution, markUnknown, observeExecution, reconcileExecution, type Clock, type ExecutionSla } from '../fleet/execution-sla.js';

export interface ChildExecution extends DelegatedRun {
  execution_sla?: ExecutionSla;
  reconcile_required?: boolean;
  terminal_observation?: { state: 'completed' | 'failed' | 'cancelled'; event_id: string };
}
function observation(status: Run['status']) {
  if (status === 'completed' || status === 'cancelled' || status === 'failed') return status;
  if (status === 'permission_denied') return 'failed';
  if (status === 'running' || status === 'waiting_approval') return 'running';
}

/** Evaluate claimed work only. The queue wait has no external side effect to acknowledge. */
export function evaluateChildExecution(store: Store, run: ChildExecution, clock: Clock = Date.now) {
  if (!run.delegation_packet || !run.queue_claimed_at || run.queue_state === 'queued') return;
  const sla = run.execution_sla ??= beginExecution(() => Date.parse(run.queue_claimed_at!));
  evaluateExecution(sla, clock);
  if (sla.reconcile_required && (!run.reconcile_required || run.status !== 'unknown' || run.queue_state !== 'unknown')) {
    run.status = run.queue_state = 'unknown';
    run.reconcile_required = true;
    run.updated_at = new Date(clock()).toISOString();
    store.emit('run.sla_unknown', run.ref, { owner_ref: run.owner_ref, run_ref: run.ref }, { reason: sla.reason, reconcile_required: true }, ++run.revision);
  }
  return sla;
}

const watched = new WeakSet<Store>();
export function watchChildExecutions(store: Store, clock: Clock = Date.now) {
  if (watched.has(store)) return;
  watched.add(store);
  store.subscribers.add(event => {
    // Transport deltas carry the isolated run lane; Herdr reports the linked
    // run in its correlation. Neither a queue lease nor an unrelated machine
    // sample is evidence of a child heartbeat.
    const lane = event.event_type === 'chat.turn_delta' && event.data.thread_key;
    const deltaRef = typeof lane === 'string' && lane.startsWith('run:') ? lane.slice(4) : undefined;
    const heartbeat = !!deltaRef || (event.event_type === 'herdr.state_changed' && ['working', 'blocked', 'idle'].includes(String(event.data.state)));
    if (!heartbeat && !['run.reconciled', 'run.status_changed', 'run.turn_finalized', 'run.claimed'].includes(event.event_type)) return;
    const run: ChildExecution | undefined = store.runs.get(deltaRef ?? event.correlation.run_ref ?? event.aggregate_ref);
    if (!run?.delegation_packet || !run.queue_claimed_at || run.owner_ref !== event.correlation.owner_ref) return;
    const sla = run.execution_sla ??= beginExecution(() => Date.parse(run.queue_claimed_at!));
    const evidence = observation(run.status);
    if (event.event_type === 'run.reconciled') {
      reconcileExecution(sla, evidence, clock);
      run.reconcile_required = sla.reconcile_required;
    } else if (event.event_type === 'run.status_changed' || event.event_type === 'run.turn_finalized') {
      if (evidence && evidence !== 'running') run.terminal_observation = { state: evidence, event_id: event.event_id };
      if (sla.reason === 'outcome_unknown' && evidence && evidence !== 'running') {
        reconcileExecution(sla, evidence, clock);
        run.reconcile_required = false;
      } else if (evidence) observeExecution(sla, evidence, clock);
      else if (run.status === 'unknown' && !sla.reconcile_required) markUnknown(sla, 'outcome_unknown');
    } else if (heartbeat) {
      observeExecution(sla, 'running', clock);
    }
    evaluateChildExecution(store, run, clock);
  });
}
export function sweepChildExecutions(store: Store, clock: Clock = Date.now) {
  watchChildExecutions(store, clock);
  for (const run of store.runs.values()) evaluateChildExecution(store, run, clock);
}

/** Late terminal replies from synchronous drivers are local evidence for this
 * exact run. No driver launch, prompt or retry is reachable from this path. */
export function reconcileChildObservation(store: Store, run: ChildExecution, clock: Clock = Date.now) {
  const sla = evaluateChildExecution(store, run, clock);
  const evidence = run.terminal_observation;
  if (!sla?.reconcile_required || !evidence) return false;
  reconcileExecution(sla, evidence.state, clock);
  run.status = run.queue_state = evidence.state;
  run.reconcile_required = false;
  run.updated_at = new Date(clock()).toISOString();
  store.emit('run.reconciled', run.ref, { owner_ref: run.owner_ref, run_ref: run.ref },
    { status: run.status, evidence_event_id: evidence.event_id }, ++run.revision);
  return true;
}
