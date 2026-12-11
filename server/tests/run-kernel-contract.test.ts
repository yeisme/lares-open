import { describe, expect, test } from 'bun:test';
import {
  ERROR_RECOVERY_REGISTRY, InMemoryRunRepository, RunKernelError, RUN_STATUSES, RUN_TRANSITIONS,
  assertTransition, isTerminal, transition,
} from '../src/run-kernel/index.js';
import type { RunSnapshot, TransitionInput } from '../src/run-kernel/index.js';

const snapshot = (status: RunSnapshot['status'] = 'accepted', revision = 0): RunSnapshot => ({
  owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1', status,
  revision, reconcile_required: status === 'unknown' || status === 'reconciling', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
});
const input = (to: RunSnapshot['status'], expected_revision = 0, extra: Partial<TransitionInput> = {}): TransitionInput => ({
  owner_ref: 'owner-a', run_ref: 'run-1', expected_revision, event: { event_ref: `evt-${to}`, to }, ...extra,
});

 describe('RunLifecycle contract', () => {
  test('freezes the nine states and the design transition graph', () => {
    expect(RUN_STATUSES).toEqual(['accepted', 'queued', 'running', 'cancelling', 'cancelled', 'succeeded', 'failed', 'unknown', 'reconciling']);
    expect(RUN_TRANSITIONS.accepted).toEqual(['queued']);
    expect(RUN_TRANSITIONS.queued).toEqual(['running', 'failed']);
    expect(RUN_TRANSITIONS.running).toEqual(['cancelling', 'succeeded', 'failed', 'unknown']);
    expect(RUN_TRANSITIONS.cancelling).toEqual(['cancelled', 'unknown']);
    expect(RUN_TRANSITIONS.unknown).toEqual(['reconciling']);
    expect(RUN_TRANSITIONS.reconciling).toEqual(['succeeded', 'failed', 'unknown']);
    expect(isTerminal('succeeded')).toBe(true);
  });

  test('accepts every legal transition and increments revision', () => {
    let current = snapshot();
    for (const to of ['queued', 'running', 'unknown', 'reconciling', 'succeeded'] as const) {
      current = transition(current, input(to, current.revision));
    }
    expect(current.status).toBe('succeeded');
    expect(current.revision).toBe(5);
    expect(current.reconcile_required).toBe(false);
  });

  test('rejects invalid transitions with a registered stable error', () => {
    expect(() => assertTransition(snapshot('accepted'), input('running'))).toThrow(RunKernelError);
    try { assertTransition(snapshot('accepted'), input('running')); } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_transition', recovery: { retry: false, recovery: 'none' } });
    }
    expect(ERROR_RECOVERY_REGISTRY.invalid_transition.recovery).toBe('none');
  });

  test('rejects stale revisions and fenced workers before state changes', () => {
    expect(() => assertTransition(snapshot('running', 4), input('succeeded', 3))).toThrow('revision_conflict');
    const fenced = { ...snapshot('running', 4), fencing_token: 'worker-a' };
    expect(() => assertTransition(fenced, input('succeeded', 4, { fencing_token: 'worker-b' }))).toThrow('worker_fenced');
  });

  test('terminal states are immutable except explicit versioned reconcile', () => {
    for (const status of ['cancelled', 'succeeded', 'failed'] as const) {
      expect(() => assertTransition(snapshot(status, 3), input('running', 3))).toThrow('invalid_transition');
      expect(() => assertTransition(snapshot(status, 3), input(status === 'succeeded' ? 'failed' : 'succeeded', 3))).toThrow('invalid_transition');
      expect(() => assertTransition(snapshot(status, 3), input('succeeded', 2, { event: { event_ref: 'reconcile', to: 'succeeded', reconcile: true } }))).toThrow('revision_conflict');
    }
    expect(() => assertTransition(snapshot('succeeded', 3), { ...input('failed', 3), event: { event_ref: 'reconcile', to: 'failed', reconcile: true, evidence_ref: 'receipt-1' } })).not.toThrow();
  });

  test('rejects terminal correction without evidence_ref', () => {
    try {
      assertTransition(snapshot('succeeded', 3), {
        ...input('failed', 3), event: { event_ref: 'reconcile', to: 'failed', reconcile: true },
      });
      throw new Error('expected transition to be rejected');
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_transition' });
    }
  });

  test('accepts evidence-backed terminal correction and increments revision', () => {
    const next = transition(snapshot('succeeded', 3), {
      ...input('failed', 3), event: { event_ref: 'reconcile', to: 'failed', reconcile: true, evidence_ref: 'receipt-1' },
    });
    expect(next.status).toBe('failed');
    expect(next.revision).toBe(4);
  });

  test('allows unknown to reconciling without evidence_ref', () => {
    expect(() => assertTransition(snapshot('unknown', 3), input('reconciling', 3))).not.toThrow();
  });

  test('foreign owner is indistinguishable from not found on read', async () => {
    const repo = new InMemoryRunRepository();
    await repo.admit({ owner_ref: 'owner-a', run_ref: 'run-1', command_ref: 'cmd-1', payload_digest: 'digest-1' });
    expect(await repo.read('run-1', 'owner-b')).toBeNull();
  });
});
