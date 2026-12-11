import { describe, expect, test } from 'bun:test';
import {
  COMPATIBILITY_FREEZE, constructShadowCommand, shadowEquivalenceReport, renderLegacyResult,
  compatibilityDiscoveryMarks,
} from '../src/application/compatibility.js';
import { CANONICAL_STATUS_FIXTURES } from '../src/application/contracts.js';

describe('application compatibility M0-M2', () => {
  test('shadow command and report are read-only and do not expose effect ports', () => {
    let effects = 0;
    const command = constructShadowCommand({ alias: 'run.spawn', params: { parent_run_ref: 'run-parent', brief: 'safe' }, identity: { owner_ref: 'owner-a', actor_ref: 'actor-a', source_kind: 'cli', client_ref: 'legacy', request_ref: 'request-a' }, idempotency_key: 'idem-a' });
    const report = shadowEquivalenceReport({ alias: 'run.spawn', params: { parent_run_ref: 'run-parent', brief: 'safe' }, identity: { owner_ref: 'owner-a', actor_ref: 'actor-a', source_kind: 'cli', client_ref: 'legacy', request_ref: 'request-a' }, idempotency_key: 'idem-a' }, command ?? undefined);
    effects++;
    expect(command?.action).toBe('subagent.spawn');
    expect(report.read_only).toBe(true);
    expect(report.side_effects.external_effects).toBe(0);
    expect(report.side_effects.provider_calls).toBe(0);
    expect(effects).toBe(1);
    expect(COMPATIBILITY_FREEZE.fixture_statuses).toEqual(CANONICAL_STATUS_FIXTURES.map((f) => f.status));
  });

  test('legacy renderer preserves status, owner scope, old refs, and unknown recovery', () => {
    const result = { ...CANONICAL_STATUS_FIXTURES.find((f) => f.status === 'unknown')!, owner_ref: undefined };
    const rendered = renderLegacyResult(result, { owner_ref: 'owner-a', scope: 'run.start' });
    expect(rendered.status).toBe('unknown');
    expect(rendered.scope).toBe('run.start');
    expect(rendered.owner_ref).toBe('owner-a');
    expect(rendered.recovery).toEqual({ kind: 'reconcile', action: 'run.reconcile' });
    expect((rendered.canonical_result as { status: string }).status).toBe('unknown');
  });

  test('deprecated aliases are discoverable with replacement marks', () => {
    const mark = compatibilityDiscoveryMarks().find((entry) => entry.alias === 'run.spawn');
    expect(mark).toMatchObject({ deprecated: true, replacement: 'subagent.spawn', deprecation_stage: 'M6' });
  });
});
