import { describe, expect, test } from 'bun:test';
import { ApplicationRollout, rollbackDrill } from '../src/application/rollout.js';
import type { CanonicalResult } from '../src/application/contracts.js';

describe('application compatibility M3-M6 rollout and rollback', () => {
  test('flag on/off shares admission and effect fences without duplicate effects', async () => {
    const rollout = new ApplicationRollout(['run.start']);
    let canonical = 0; let legacy = 0; let provider = 0;
    const input = { owner_ref: 'owner-a', action: 'run.start', idempotency_key: 'idem-1', payload_digest: 'sha256:one' };
    rollout.setCanonicalEnabled('run.start', true);
    expect((await rollout.dispatch(input, { canonical: () => { canonical++; return 'canonical'; }, legacy: () => { legacy++; return 'legacy'; } })).result).toBe('canonical');
    rollout.rollback('run.start');
    expect((await rollout.dispatch(input, { canonical: () => { canonical++; return 'canonical'; }, legacy: () => { legacy++; return 'legacy'; } })).replayed).toBe(true);
    expect((await rollout.performEffect(input, () => { provider++; return 'submitted'; })).replayed).toBe(false);
    rollout.restore('run.start');
    expect((await rollout.performEffect(input, () => { provider++; return 'submitted-again'; })).replayed).toBe(true);
    expect({ canonical, legacy, provider }).toEqual({ canonical: 1, legacy: 0, provider: 1 });
  });

  test('read-only degraded mode rejects admission and rollback preserves unknown reconcile state', () => {
    const rollout = new ApplicationRollout(['run.start']); rollout.setCanonicalEnabled('run.start', true); rollout.setReadOnly(true);
    expect(rollout.mode('run.start')).toBe('read_only');
    expect(rollout.dispatch({ owner_ref: 'owner-a', action: 'run.start', payload_digest: 'sha256:x', idempotency_key: 'idem-x' }, { canonical: () => 'x', legacy: () => 'y' })).rejects.toThrow('rollout_read_only');
    const unknown: CanonicalResult = { schema: 'assistant.canonical_result.v1', command_ref: 'cmd-u', action: 'run.start', status: 'unknown', outcome: 'uncertain', resource: { kind: 'run', ref: 'run-u', revision: 8 }, receipt_ref: null, events: null, error: null, recovery: { kind: 'reconcile', action: 'run.reconcile' }, replayed: false, accepted_at: '2026-11-19T00:00:00.000Z' };
    expect(rollbackDrill(unknown)).toMatchObject({ preserved_revision: 8, status: 'unknown', reconcileable: true, external_submissions: 0 });
  });
});
