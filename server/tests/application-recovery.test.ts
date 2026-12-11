import { describe, expect, test } from 'bun:test';
import { recoveryHint, recoveryHintResult, isRetryAllowed, uncertainResult, UNCERTAIN_FAILURES } from '../src/application/recovery.js';

describe('application recovery contract', () => {
  test('timeout, interruption, worker loss and restart are unknown/reconcile-only', () => {
    for (const failure of ['timeout', 'transport_interruption', 'worker_loss', 'process_restart'] as const) {
      const result = uncertainResult({ command_ref: `cmd-${failure}`, action: 'run.start' }, failure);
      expect(['unknown', 'reconcile_required']).toContain(result.status);
      expect(result.status).not.toBe('failed');
      expect(result.outcome).toBe('uncertain');
      expect(result.error?.retryable).toBe(false);
      expect(result.recovery.kind).toBe('reconcile');
      expect(UNCERTAIN_FAILURES[failure].retryable).toBe(false);
      expect(isRetryAllowed(result)).toBe(false);
    }
  });

  test('remaining hints are safe and consumable without provider data', () => {
    for (const code of ['cursor_expired', 'dependency_unavailable', 'approval_feedback', 'kill_switch'] as const) {
      const hint = recoveryHint(code, { feedback: code === 'approval_feedback' ? 'owner chose another scope' : undefined });
      expect(hint.code).toBe(code);
      expect(hint.message).not.toMatch(/provider|prompt|key|https?:\/\//i);
      expect(JSON.stringify(hint)).not.toMatch(/raw|secret|credential/i);
      const result = recoveryHintResult({ command_ref: 'cmd-safe', action: 'run.start' }, code);
      expect(result.error).not.toBeNull();
    }
  });
});
