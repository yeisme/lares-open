import { describe, expect, test } from 'bun:test';
import { CANONICAL_RESULT_FIXTURES, canonicalResultForStatus } from '../src/application/result.js';

describe('canonical result builder', () => {
  test('provides one fixture for each status', () => {
    expect(Object.keys(CANONICAL_RESULT_FIXTURES).sort()).toEqual(['accepted', 'failed', 'queued', 'reconcile_required', 'replayed', 'running', 'succeeded', 'unknown']);
    for (const result of Object.values(CANONICAL_RESULT_FIXTURES)) expect(result.schema).toBe('assistant.canonical_result.v1');
  });
  test('unknown and reconcile results never become completed or failed', () => {
    for (const status of ['unknown', 'reconcile_required'] as const) {
      const result = canonicalResultForStatus(status);
      expect(result.outcome).toBe('uncertain'); expect(result.recovery.kind).toBe('reconcile');
    }
  });
});
