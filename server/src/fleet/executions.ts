import { ControlPlaneApiError } from '../errors.js';
import { beginExecution, evaluateExecution, markUnknown, observeExecution, reconcileExecution, type Clock, type ExecutionSla } from './execution-sla.js';
import type { FleetStore } from './store.js';
import type { NodeAgent } from './types.js';

export type FleetExecution = ExecutionSla & {
  execution_ref: string; machine_ref: string; name: string; terminal_id?: string; request_digest: string;
};
function observed(agent: NodeAgent) {
  if (agent.status === 'done') return 'completed';
  if (['working', 'idle', 'blocked'].includes(agent.status)) return 'running';
}

export class FleetExecutions {
  constructor(private readonly store: FleetStore, private readonly clock: Clock) {}

  async begin(owner: string, ref: string, machine: string, name: string, digest: string) {
    const prior = this.store.get<FleetExecution>('execution', ref);
    if (prior) {
      if (prior.request_digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Execution payload changed.');
      throw this.fence(this.get(owner, ref));
    }
    this.store.put('execution', ref, owner, { ...beginExecution(this.clock), execution_ref: ref, machine_ref: machine, name, request_digest: digest });
    // Record the identity before issuing a command whose ACK may be lost.
    await this.store.settle();
  }

  fence(execution: FleetExecution) {
    return new ControlPlaneApiError(409, 'reconcile_required', 'Inspect the original Fleet execution.', false, 'reconcile', undefined,
      { execution_ref: execution.execution_ref, state: execution.state, reconcile_required: execution.reconcile_required });
  }

  get(owner: string, ref: string): FleetExecution {
    if (this.store.ownerOf('execution', ref) !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Execution not found.');
    const execution = this.store.get<FleetExecution>('execution', ref)!;
    const before = execution.state;
    evaluateExecution(execution, this.clock);
    if (execution.state !== before) this.store.put('execution', ref, owner, execution);
    return execution;
  }

  uncertain(owner: string, ref: string, timeout: boolean) {
    const execution = this.get(owner, ref);
    if (!execution.reconcile_required) markUnknown(execution, timeout ? 'ack_timeout' : 'outcome_unknown');
    this.store.put('execution', ref, owner, execution);
    return this.fence(execution);
  }

  stopped(owner: string, ref: string) {
    const execution = this.get(owner, ref);
    if (execution.reconcile_required) reconcileExecution(execution, 'cancelled', this.clock);
    else observeExecution(execution, 'cancelled', this.clock);
    this.store.put('execution', ref, owner, execution);
  }

  observe(owner: string, ref: string, agent: NodeAgent, reconcile = false) {
    const execution = this.get(owner, ref);
    const state = observed(agent);
    execution.terminal_id = agent.terminal_id;
    if (reconcile) reconcileExecution(execution, state, this.clock);
    else if (state) observeExecution(execution, state, this.clock);
    else if (execution.state === 'running' || execution.state === 'awaiting_ack') markUnknown(execution, 'outcome_unknown');
    this.store.put('execution', ref, owner, execution);
    return execution;
  }
}
