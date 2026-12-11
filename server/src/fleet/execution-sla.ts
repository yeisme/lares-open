export const ACK_SLA_MS = 5_000;
export const HEARTBEAT_SLA_MS = 10_000;
export type ExecutionState = 'awaiting_ack' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';
export interface ExecutionSla {
  state: ExecutionState;
  dispatched_at_ms: number;
  ack_at_ms?: number;
  heartbeat_at_ms?: number;
  reconcile_required: boolean;
  reason?: 'ack_timeout' | 'heartbeat_timeout' | 'outcome_unknown';
}
export type Clock = () => number;

export function beginExecution(clock: Clock = Date.now): ExecutionSla {
  return { state: 'awaiting_ack', dispatched_at_ms: clock(), reconcile_required: false };
}

export function markUnknown(sla: ExecutionSla, reason: ExecutionSla['reason']) {
  sla.state = 'unknown';
  sla.reconcile_required = true;
  sla.reason = reason;
}
export function evaluateExecution(sla: ExecutionSla, clock: Clock = Date.now) {
  if (sla.state === 'awaiting_ack' && clock() - sla.dispatched_at_ms > ACK_SLA_MS) markUnknown(sla, 'ack_timeout');
  if (sla.state === 'running' && clock() - (sla.heartbeat_at_ms ?? sla.ack_at_ms!) > HEARTBEAT_SLA_MS) markUnknown(sla, 'heartbeat_timeout');
  return sla;
}
type Observation = Exclude<ExecutionState, 'awaiting_ack' | 'unknown'>;
function applyObservation(sla: ExecutionSla, state: Observation, at: number) {
  sla.state = state;
  sla.ack_at_ms ??= at;
  sla.heartbeat_at_ms = at;
  sla.reconcile_required = false;
  delete sla.reason;
}
export function observeExecution(sla: ExecutionSla, state: Observation, clock: Clock = Date.now) {
  const at = clock();
  evaluateExecution(sla, () => at);
  if (sla.state === 'running' || sla.state === 'awaiting_ack') applyObservation(sla, state, at);
}

/** The caller has read the original execution's status. Missing evidence leaves the fence in place. */
export function reconcileExecution(sla: ExecutionSla, evidence: Observation | undefined, clock: Clock = Date.now) {
  if (sla.reconcile_required && evidence) applyObservation(sla, evidence, clock());
  return sla;
}
