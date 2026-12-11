import { RunKernelError } from './errors.js';
import type { RunSnapshot, RunStatus, TransitionInput } from './types.js';

export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  accepted: ['queued'],
  queued: ['running', 'failed'],
  running: ['cancelling', 'succeeded', 'failed', 'unknown'],
  cancelling: ['cancelled', 'unknown'],
  unknown: ['reconciling'],
  reconciling: ['succeeded', 'failed', 'unknown'],
  cancelled: [],
  succeeded: [],
  failed: [],
};

export function isTerminal(status: RunStatus): status is 'cancelled' | 'succeeded' | 'failed' {
  return status === 'cancelled' || status === 'succeeded' || status === 'failed';
}

export function assertTransition(current: RunSnapshot, input: TransitionInput): void {
  if (current.owner_ref !== input.owner_ref) throw new RunKernelError('owner_not_found');
  if (current.revision !== input.expected_revision) throw new RunKernelError('revision_conflict');
  if (current.fencing_token !== undefined && input.fencing_token !== current.fencing_token) {
    throw new RunKernelError('worker_fenced');
  }
  const allowed = RUN_TRANSITIONS[current.status].includes(input.event.to);
  // A terminal settlement may only be corrected by an explicitly versioned reconcile.
  const terminalReconcile = isTerminal(current.status) && input.event.reconcile === true
    && isTerminal(input.event.to)
    && typeof input.event.evidence_ref === 'string' && input.event.evidence_ref.trim().length > 0
    && input.expected_revision === current.revision;
  if (!allowed && !terminalReconcile) throw new RunKernelError('invalid_transition');
  if (input.event.to === 'unknown' && current.status !== 'unknown') return;
  if (current.status === 'unknown' && input.event.to !== 'reconciling') throw new RunKernelError('invalid_transition');
}

export class RunLifecycle {
  static readonly transitions = RUN_TRANSITIONS;
  static assert(current: RunSnapshot, input: TransitionInput): void { assertTransition(current, input); }
  static apply(current: RunSnapshot, input: TransitionInput, now?: string): RunSnapshot { return transition(current, input, now); }
}

export function transition(current: RunSnapshot, input: TransitionInput, now = new Date().toISOString()): RunSnapshot {
  assertTransition(current, input);
  return {
    ...current,
    status: input.event.to,
    revision: current.revision + 1,
    reconcile_required: input.event.to === 'unknown',
    ...(input.fencing_token ? { fencing_token: input.fencing_token } : {}),
    updated_at: now,
  };
}
