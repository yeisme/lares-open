import { describe, expect, test } from 'bun:test';
import {
  APPLICATION_ERROR_FIXTURES,
  CANONICAL_RESULT_FORBIDDEN_KEYS,
  CANONICAL_STATUS_FIXTURES,
  type CanonicalResult,
} from '../src/application/index.js';

describe('canonical result contract', () => {
  test('has one fixture for each accepted status', () => {
    expect(CANONICAL_STATUS_FIXTURES).toHaveLength(8);
    expect(CANONICAL_STATUS_FIXTURES.map((result) => result.status)).toEqual([
      'accepted', 'queued', 'running', 'succeeded', 'failed', 'unknown', 'replayed', 'reconcile_required',
    ]);
    for (const result of CANONICAL_STATUS_FIXTURES) {
      expect(result.schema).toBe('assistant.canonical_result.v1');
      expect(result.command_ref).toStartWith('cmd_');
      expect(result.resource?.revision).toBeGreaterThan(0);
      expect(typeof result.replayed).toBe('boolean');
      expect(result.accepted_at).toMatch(/Z$/);
    }
  });

  test('unknown and replayed semantics are explicit', () => {
    const unknown = CANONICAL_STATUS_FIXTURES.find((r) => r.status === 'unknown')!;
    expect(unknown.recovery).toMatchObject({ kind: 'reconcile', action: 'run.reconcile' });
    expect(unknown.replayed).toBe(false);
    const replayed = CANONICAL_STATUS_FIXTURES.find((r) => r.status === 'replayed')!;
    expect(replayed.replayed).toBe(true);
  });

  test('canonical result structure cannot carry sensitive fields', () => {
    const resultKeys = ['schema', 'command_ref', 'action', 'status', 'outcome', 'resource', 'receipt_ref', 'events', 'error', 'recovery', 'replayed', 'accepted_at'];
    for (const key of CANONICAL_RESULT_FORBIDDEN_KEYS) expect(resultKeys).not.toContain(key);
    const result: CanonicalResult = CANONICAL_STATUS_FIXTURES[0]!;
    expect(JSON.stringify(result)).not.toMatch(/provider_payload|raw_prompt|absolute_host_path|upstream_url/);
    for (const error of APPLICATION_ERROR_FIXTURES) expect(Object.keys(error)).not.toContain('key');
  });
});
