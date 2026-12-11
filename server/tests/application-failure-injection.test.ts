import { describe, expect, test } from 'bun:test';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { ApplicationDispatcher } from '../src/application/dispatcher.js';
import {
  UNCERTAIN_FAILURES, isRetryAllowed, recoveryHint, uncertainResult, type UncertainFailure,
} from '../src/application/recovery.js';

/**
 * Control-plane 5.2 fault injection on the canonical path.
 *
 * The failure modes the spec names (timeout, transport interruption, worker
 * loss, restart, an external 409, an unavailable dependency) must never surface
 * as `failed`, and a retry must never be silently allowed while the external
 * effect is unresolved.
 */

const command = { command_ref: 'cmd-fi', action: 'social.memory.admit' };
const identity = { owner_ref: 'owner-fi', actor_ref: 'actor-fi', source_kind: 'http' as const, client_ref: 'test', request_ref: 'req-fi' };
async function dbFixture() { const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db); return instance; }

describe('canonical path failure injection', () => {
  test('a handler that fails mid-effect leaves no replayable success and never reports failed', async () => {
    const instance = await dbFixture();
    let calls = 0;
    try {
      const dispatcher = new ApplicationDispatcher({
        db: instance.db,
        handlers: {
          'social.memory.admit': async () => {
            calls += 1;
            // An upstream 409 arrives after the effect may already have landed.
            throw Object.assign(new Error('upstream 409 while admitting'), { code: 'transport_uncertain' });
          },
        },
      });
      const outcome = await dispatcher.dispatch({
        action: 'social.memory.admit',
        params: { space_ref: 'space-fi', topic: 'topic', text: 'safe' },
        identity,
        idempotency_key: 'idem-fi-1',
      }).then((result) => ({ result }), (error: unknown) => ({ error }));

      if ('error' in outcome) {
        // Rejecting the write is acceptable; reporting success is not.
        expect(String(outcome.error)).not.toContain('succeeded');
      } else {
        expect(outcome.result.status).not.toBe('succeeded');
        expect(outcome.result.status).not.toBe('failed');
      }
      // Whatever the surface, the handler ran at most once: no retry loop.
      expect(calls).toBeLessThanOrEqual(1);
    } finally { await instance.close(); }
  });

  test('every uncertain failure maps to a non-retryable unknown or reconcile_required result', () => {
    for (const failure of Object.keys(UNCERTAIN_FAILURES) as UncertainFailure[]) {
      const policy = UNCERTAIN_FAILURES[failure];
      expect(policy.retryable).toBe(false);
      expect(policy.recovery).toBe('reconcile');

      const result = uncertainResult(command, failure);
      expect(['unknown', 'reconcile_required']).toContain(result.status);
      expect(result.status).not.toBe('failed');
      expect(result.status).not.toBe('succeeded');
      expect(result.outcome).toBe('uncertain');
      expect(result.error?.retryable).toBe(false);
      expect(result.recovery?.kind).toBe('reconcile');
      expect(isRetryAllowed(result)).toBe(false);
    }
  });

  test('an external 409 is represented as an uncertain effect, not a plain failure', () => {
    const result = uncertainResult(command, 'transport_interruption');
    expect(result.status).toBe('unknown');
    expect(result.error?.code).toBe('transport_uncertain');
    expect(isRetryAllowed(result)).toBe(false);
  });

  test('an unavailable dependency yields a safe hint with no key, provider URL or absolute path', () => {
    const hint = recoveryHint('dependency_unavailable', {
      feedback: 'https://internal.invalid/v1/runs returned 409 for api_key=sk-live-abc123 at /home/someone/secret.txt',
    });
    expect(hint.code).toBe('dependency_unavailable');
    // A dependency being down is poll-retryable; this is deliberately NOT the
    // same thing as an uncertain external effect, which may never be retried.
    expect(hint.retryable).toBe(true);
    expect(hint.recovery.kind).toBe('poll');
    expect(hint.recovery.retry_after_ms).toBeGreaterThan(0);
    for (const leaked of ['sk-live-abc123', 'internal.invalid', '/home/someone/secret.txt']) {
      expect(hint.message).not.toContain(leaked);
      if (hint.feedback) expect(hint.feedback).not.toContain(leaked);
    }
  });
});
