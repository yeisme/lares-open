import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../packages/contracts/src/social-workos.js';
import { ControlPlaneApiError } from '../errors.js';
import type { ControlPlane } from '../core.js';

export function assertDecisionWrite(control: ControlPlane, owner: string) {
  if (control.store.deviceLocked.get(owner)) {
    throw new ControlPlaneApiError(423, 'device_locked', 'Unlock to continue.');
  }
  control.assertWritable();
}

export async function decisionMutation<T>(
  control: ControlPlane,
  owner: string,
  action: string,
  key: string | null | undefined,
  input: unknown,
  work: () => Promise<T>,
) {
  assertDecisionWrite(control, owner);
  if (!key?.trim()) {
    throw new ControlPlaneApiError(400, 'idempotency_key_required', 'An Idempotency-Key is required.');
  }
  const scope = JSON.stringify(['decisions', owner, action, key]);
  const digest = createHash('sha256').update(canonicalJson(input)).digest('hex');
  const store = control.store;
  const prior = store.mutationIdempotency.get(scope);
  if (prior) {
    if (prior.digest !== digest) {
      throw new ControlPlaneApiError(409, 'idempotency_conflict', 'The key belongs to a different request.');
    }
    const saved = prior.result as {
      value?: T;
      error?: { status: number; code: string; message: string; recovery?: string; details?: Record<string, unknown> };
    };
    if (saved.error) {
      throw new ControlPlaneApiError(
        saved.error.status,
        saved.error.code,
        saved.error.message,
        false,
        saved.error.recovery,
        undefined,
        saved.error.details,
      );
    }
    if (!('value' in saved)) {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'The original operation has no confirmed result.');
    }
    return structuredClone(saved.value as T);
  }
  store.mutationIdempotency.set(scope, { digest, result: {} });
  store.onMutation();
  if ('flushPersistence' in store && typeof store.flushPersistence === 'function') await store.flushPersistence();
  try {
    assertDecisionWrite(control, owner);
    const value = await work();
    store.mutationIdempotency.set(scope, { digest, result: { value: structuredClone(value) } });
    return value;
  } catch (err) {
    const e = err instanceof ControlPlaneApiError
      ? err
      : new ControlPlaneApiError(500, 'decision_operation_unknown', 'Operation could not be confirmed.');
    store.mutationIdempotency.set(scope, {
      digest,
      result: {
        error: { status: e.status, code: e.code, message: e.message, recovery: e.recovery, details: e.details },
      },
    });
    throw e;
  } finally {
    store.onMutation();
  }
}

export async function readDecisionBody(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Expected a JSON request body.');
  }
}
