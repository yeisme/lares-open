import { digestOf } from '../contracts/lares-bot.js';
import type { ToolTraceEntry } from '../steward/llm.js';

export type RunBudget = {
  correlation_id: string;
  depth?: number;
  max_steps: number;
  max_tokens: number;
  max_cost_usd: number;
  max_wall_ms: number;
  /** Absolute deadline inherited by a child, including time spent waiting to start. */
  deadline_ms?: number;
};

type Limit = 'max_steps' | 'max_tokens' | 'max_cost_usd' | 'max_wall_ms';
type Decision = { status: 'running' }
  | { status: 'blocked'; reason: 'loop_detected'; pattern: 'repeated_failure' | 'oscillation' }
  | { status: 'blocked'; reason: 'budget_exceeded'; limit: Limit };
export type GuardStatus = Decision & {
  budget: RunBudget;
  usage: { steps: number; tokens: number; cost_usd: number; wall_ms: number };
};
type Observation = { signature: string; failed: boolean };
export type GuardCheckpoint = { status: GuardStatus; started_at_ms: number; window: Observation[] };

type ToolObservation = Pick<ToolTraceEntry, 'name' | 'args' | 'status'>;
export type StepUsage = { tokens: number; cost_usd: number; tools?: readonly ToolObservation[] };

function nonnegative(value: number, integer = false): void {
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value))) {
    throw new RangeError('Budget and usage must be finite, nonnegative and in the declared units.');
  }
}

/** One guard per run. Poll status before work (including idle wall-time checks), and
 * record each completed step with its measured usage before taking the checkpoint. */
export class LoopAndBudgetGuard {
  private budget: RunBudget;
  private started: number;
  private steps = 0;
  private tokens = 0;
  private cost = 0;
  private window: Observation[] = [];
  private decision: Decision = { status: 'running' };

  constructor(budget: RunBudget, private readonly now: () => number = Date.now) {
    const depth = budget.depth ?? 0;
    if (!budget.correlation_id.trim() || !Number.isInteger(depth) || depth < 0 || depth > 2) {
      throw new RangeError('A correlation_id and a run depth between 0 and 2 are required.');
    }
    nonnegative(budget.max_steps, true);
    nonnegative(budget.max_tokens, true);
    nonnegative(budget.max_cost_usd);
    nonnegative(budget.max_wall_ms, true);
    if (budget.deadline_ms !== undefined) nonnegative(budget.deadline_ms, true);
    this.started = now();
    const deadline_ms = Math.min(budget.deadline_ms ?? Infinity, this.started + budget.max_wall_ms);
    this.budget = { ...budget, depth, deadline_ms, max_wall_ms: Math.max(0, deadline_ms - this.started) };
  }

  snapshot(): GuardCheckpoint {
    return { status: this.status(), started_at_ms: this.started, window: structuredClone(this.window) };
  }

  static restore(saved: GuardCheckpoint, now: () => number = Date.now): LoopAndBudgetGuard {
    const { usage, budget, ...decision } = saved.status;
    const guard = new LoopAndBudgetGuard(budget, now);
    guard.started = saved.started_at_ms;
    guard.budget = { ...budget };
    guard.steps = usage.steps;
    guard.tokens = usage.tokens;
    guard.cost = usage.cost_usd;
    guard.decision = decision;
    guard.window = structuredClone(saved.window);
    return guard;
  }

  status(): GuardStatus {
    const time = this.now();
    const usage = { steps: this.steps, tokens: this.tokens, cost_usd: this.cost, wall_ms: Math.max(0, time - this.started) };
    if (this.decision.status === 'running') {
      let limit: Limit | undefined;
      if (this.steps > this.budget.max_steps) limit = 'max_steps';
      else if (this.tokens > this.budget.max_tokens) limit = 'max_tokens';
      else if (this.cost - this.budget.max_cost_usd > Number.EPSILON * this.budget.max_cost_usd) limit = 'max_cost_usd';
      else if (time > this.budget.deadline_ms!) limit = 'max_wall_ms';
      if (limit) this.decision = { status: 'blocked', reason: 'budget_exceeded', limit };
    }
    return { ...this.decision, budget: { ...this.budget }, usage };
  }

  recordStep(step: StepUsage): GuardStatus {
    if (this.decision.status === 'blocked') return this.status();
    nonnegative(step.tokens, true);
    nonnegative(step.cost_usd);
    const observations = (step.tools ?? []).map(call => ({
      signature: digestOf([call.name, call.args]), failed: call.status === 'error' || call.status === 'blocked',
    }));
    this.steps++;
    this.tokens += step.tokens;
    this.cost += step.cost_usd;
    const status = this.status();
    if (status.status === 'blocked') return status;
    if (!observations.length) this.window = [];
    for (const observation of observations) {
      this.window.push(observation);
      if (this.window.length > 6) this.window.shift();
      const last = this.window.slice(-3);
      if (last.length === 3 && last.every(call => call.failed && call.signature === observation.signature)) {
        this.decision = { status: 'blocked', reason: 'loop_detected', pattern: 'repeated_failure' };
        break;
      }
      if (this.window.length === 6 && this.window[0].signature !== this.window[1].signature
        && this.window.every((call, i) => call.signature === this.window[i % 2].signature)) {
        this.decision = { status: 'blocked', reason: 'loop_detected', pattern: 'oscillation' };
        break;
      }
    }
    return this.status();
  }
}

/** Derive caps at dispatch time and retain the ancestor's absolute deadline. */
export function deriveChildBudget(parent: LoopAndBudgetGuard, depth: number): RunBudget {
  const { budget, usage, status } = parent.status();
  if (depth !== (budget.depth ?? 0) + 1 || depth > 2) throw new RangeError('Invalid child depth (maximum 2).');
  if (status === 'blocked') throw new RangeError('Parent run is blocked.');
  const max_steps = budget.max_steps - usage.steps;
  if (max_steps === 0) throw new RangeError('Parent step budget is exhausted.');
  return {
    correlation_id: budget.correlation_id, depth, deadline_ms: budget.deadline_ms,
    max_steps, max_tokens: budget.max_tokens - usage.tokens, max_cost_usd: Math.max(0, budget.max_cost_usd - usage.cost_usd),
    max_wall_ms: budget.max_wall_ms - usage.wall_ms,
  };
}
