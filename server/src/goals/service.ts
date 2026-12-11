import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, id, now } from '../shared/primitives.js';
import type { Goal, Observation, CompletionEvidence } from './types.js';
import type { Store } from './store.js';

export interface GoalServicePorts {
  readonly assertWritable: () => void;
  readonly store: Pick<Store, 'goals' | 'observations' | 'runs' | 'commitments' | 'evidence' | 'mutationIdempotency' | 'emit'>;
}

export class GoalService {
  constructor(
    private readonly ports: GoalServicePorts,
    private readonly queries: Pick<GoalService, 'getGoal'> = this,
  ) {}

  createGoal(
    owner_ref: string,
    input: { title: string; success_criteria: string; check_every_minutes?: number },
    idempotencyKey?: string,
  ): Goal {
    // HTTP bodies are untrusted JSON: reject wrong types as 400 instead of crashing on `.trim()` (500).
    const raw = input as unknown as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Goal body must be a JSON object.');
    }
    if (typeof raw.title !== 'string' || typeof raw.success_criteria !== 'string') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Goal title and success_criteria must be strings.');
    }
    if (raw.check_every_minutes !== undefined && (typeof raw.check_every_minutes !== 'number' || !Number.isFinite(raw.check_every_minutes) || raw.check_every_minutes < 0 || !Number.isFinite(new Date(Date.now() + raw.check_every_minutes * 60000).getTime()))) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'check_every_minutes must be a non-negative number.');
    }
    if (!input.title.trim() || !input.success_criteria.trim()) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Goal title and success_criteria are required.');
    }
    const idemScope = idempotencyKey ? `${owner_ref}:goal:${idempotencyKey}` : undefined;
    const digest = computeDigest(`${input.title.trim()}|${input.success_criteria.trim()}`);
    if (idemScope) {
      const existing = this.ports.store.mutationIdempotency.get(idemScope);
      if (existing) {
        if (existing.digest !== digest) {
          throw new ControlPlaneApiError(
            409,
            'idempotency_conflict',
            'Same Idempotency-Key used with a different goal payload.',
          );
        }
        return existing.result as Goal;
      }
    }
    const created_at = now();
    const goal: Goal = {
      ref: id('goal'),
      owner_ref,
      revision: 1,
      digest,
      title: input.title.trim(),
      success_criteria: input.success_criteria.trim(),
      status: 'active',
      next_check_at: new Date(Date.now() + (input.check_every_minutes ?? 60) * 60000).toISOString(),
      budget_remaining: 48,
      created_at,
      updated_at: created_at,
    };
    this.ports.store.goals.set(goal.ref, goal);
    this.ports.store.emit('goal.created', goal.ref, { goal_ref: goal.ref, owner_ref }, { status: goal.status }, goal.revision);
    if (idemScope) {
      this.ports.store.mutationIdempotency.set(idemScope, { digest, result: goal });
    }
    return goal;
  }

  getGoal(owner: string, ref: string) {
    const goal = this.ports.store.goals.get(ref);
    return goal?.owner_ref === owner ? goal : undefined;
  }

  /** assistant.goal_control.v1：暂停 / 继续 / 改完成标准；If-Match 或 expected_revision 做乐观并发 */
  updateGoal(
    owner: string,
    ref: string,
    input: { status?: unknown; success_criteria?: unknown; expected_revision?: number },
    ifMatch?: string,
  ): Goal {
    this.ports.assertWritable();
    const goal = this.queries.getGoal(owner, ref);
    if (!goal) throw new ControlPlaneApiError(404, 'not_found', 'Goal not found.');
    const expected = input.expected_revision ?? (ifMatch ? Number(ifMatch.replace(/^W\//i, '').replace(/^"|"$/g, '')) : undefined);
    if (expected !== undefined && expected !== goal.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Goal revision changed on another surface; refresh before retrying.', true, 'fetch_latest_and_repreview');
    }
    if (input.status !== undefined && input.status !== 'paused' && input.status !== 'active') {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Goal status must be paused or active.');
    }
    let criteria: string | undefined;
    if (input.success_criteria !== undefined) {
      criteria = typeof input.success_criteria === 'string' ? input.success_criteria.trim() : '';
      if (!criteria || criteria.length > 500) throw new ControlPlaneApiError(400, 'invalid_argument', 'success_criteria is required (1-500 characters).');
    }
    if (input.status === undefined && criteria === undefined) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Nothing to update.');
    }
    if (input.status !== undefined && (goal.status === 'completed' || goal.status === 'cancelled')) {
      throw new ControlPlaneApiError(409, 'goal_closed', 'A completed or cancelled goal cannot be paused or resumed.');
    }
    const at = now();
    if (input.status === 'paused' && !goal.paused_at) {
      goal.paused_at = at;
      goal.status = 'waiting';
    } else if (input.status === 'active' && goal.paused_at) {
      delete goal.paused_at;
      goal.status = 'active';
      goal.next_check_at = at;
    }
    if (criteria !== undefined && criteria !== goal.success_criteria) {
      goal.success_criteria = criteria;
      goal.digest = computeDigest(`${goal.title}|${criteria}`);
    }
    goal.revision++;
    goal.updated_at = at;
    this.ports.store.emit('goal.updated', goal.ref, { goal_ref: goal.ref, owner_ref: owner }, { status: goal.status, paused: Boolean(goal.paused_at) }, goal.revision);
    return goal;
  }

  addObservation(owner: string, goal_ref: string, input: { source_event_id: string; kind: string; summary: string }) {
    if (!this.queries.getGoal(owner, goal_ref)) return undefined;
    const old = [...this.ports.store.observations.values()].find(
      (o) => o.owner_ref === owner && o.source_event_id === input.source_event_id,
    );
    if (old) return old;
    const observation: Observation = {
      ref: id('obs'),
      owner_ref: owner,
      goal_ref,
      source_event_id: input.source_event_id,
      kind: input.kind,
      summary: input.summary,
      status: 'new',
      created_at: now(),
    };
    this.ports.store.observations.set(observation.ref, observation);
    this.ports.store.emit('observation.created', observation.ref, { goal_ref, owner_ref: owner }, { kind: observation.kind });
    return observation;
  }

  listRuns(owner: string, goal_ref: string) {
    return [...this.ports.store.runs.values()].filter((run) => run.owner_ref === owner && run.goal_ref === goal_ref);
  }

  completeGoal(owner: string, goalRef: string, input: { summary: string; source_ref?: string }) {
    const goal = this.queries.getGoal(owner, goalRef);
    if (!goal || !input.summary.trim()) return undefined;
    const evidence: CompletionEvidence = {
      ref: id('evidence'),
      owner_ref: owner,
      goal_ref: goalRef,
      summary: input.summary,
      source_ref: input.source_ref,
      created_at: now(),
    };
    this.ports.store.evidence.set(evidence.ref, evidence);
    goal.status = 'completed';
    goal.revision++;
    goal.updated_at = now();
    const loop = [...this.ports.store.commitments.values()].find((c) => c.goal_ref === goalRef && c.owner_ref === owner);
    if (loop) {
      loop.status = 'completed';
      loop.next_action = 'none';
      loop.updated_at = now();
    }
    this.ports.store.emit(
      'goal.completed',
      goalRef,
      { goal_ref: goalRef, owner_ref: owner },
      { evidence_ref: evidence.ref },
      goal.revision,
    );
    return { goal, evidence };
  }

  getCommitment(owner: string, goalRef: string) {
    return [...this.ports.store.commitments.values()].find((c) => c.owner_ref === owner && c.goal_ref === goalRef);
  }
}
