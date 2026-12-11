import type { CanonicalResult } from './contracts.js';
import { compatibilityDiscoveryMarks, type DiscoveryCompatibilityMark } from './compatibility.js';

export type RolloutMode = 'legacy' | 'canonical' | 'read_only';

type ActionState = {
  enabled: boolean;
  deprecated: boolean;
  read_only: boolean;
};

export type RolloutDispatchInput = {
  owner_ref: string;
  action: string;
  idempotency_key?: string;
  payload_digest: string;
};

export type RolloutDispatchResult<T> = {
  result: T;
  mode: RolloutMode;
  replayed: boolean;
};

/**
 * M3/M4 action-scoped cutover switch. The effect cache is intentionally keyed by
 * owner/action/key/digest and is shared by legacy and canonical dispatch, so a flag
 * flip can only replay the first result; it cannot call the other implementation.
 */
export class ApplicationRollout {
  private readonly actions = new Map<string, ActionState>();
  private readonly admissions = new Map<string, { digest: string; result: unknown }>();
  private readonly effects = new Map<string, { digest: string; result: unknown }>();
  private globalReadOnly = false;

  constructor(actions: readonly string[] = []) {
    for (const action of actions) this.actions.set(action, { enabled: false, deprecated: false, read_only: false });
  }

  configure(action: string, state: Partial<ActionState>): void {
    const previous = this.actions.get(action) ?? { enabled: false, deprecated: false, read_only: false };
    this.actions.set(action, { ...previous, ...state });
  }

  setCanonicalEnabled(action: string, enabled: boolean): void {
    this.configure(action, { enabled });
  }

  isCanonicalEnabled(action: string): boolean {
    return this.actions.get(action)?.enabled ?? false;
  }

  setActionReadOnly(action: string, read_only: boolean): void {
    this.configure(action, { read_only });
  }

  setReadOnly(read_only: boolean): void {
    this.globalReadOnly = read_only;
  }

  mode(action: string): RolloutMode {
    if (this.globalReadOnly || this.actions.get(action)?.read_only) return 'read_only';
    return this.isCanonicalEnabled(action) ? 'canonical' : 'legacy';
  }

  /** Admission is deduplicated before either implementation is called. */
  async dispatch<T>(input: RolloutDispatchInput, implementations: { canonical: () => Promise<T> | T; legacy: () => Promise<T> | T }): Promise<RolloutDispatchResult<T>> {
    if (this.mode(input.action) === 'read_only') throw new Error('rollout_read_only');
    const key = this.key(input);
    const existing = this.admissions.get(key);
    if (existing) {
      if (existing.digest !== input.payload_digest) throw new Error('rollout_idempotency_conflict');
      return { result: existing.result as T, mode: this.mode(input.action), replayed: true };
    }
    const mode = this.mode(input.action);
    const result = mode === 'canonical' ? await implementations.canonical() : await implementations.legacy();
    this.admissions.set(key, { digest: input.payload_digest, result });
    return { result, mode, replayed: false };
  }

  /** Worker-side effect fence. It is independent from admission and is also flag-safe. */
  async performEffect<T>(input: RolloutDispatchInput, effect: () => Promise<T> | T): Promise<{ result: T; replayed: boolean }> {
    const key = this.key(input);
    const existing = this.effects.get(key);
    if (existing) {
      if (existing.digest !== input.payload_digest) throw new Error('rollout_idempotency_conflict');
      return { result: existing.result as T, replayed: true };
    }
    const result = await effect();
    this.effects.set(key, { digest: input.payload_digest, result });
    return { result, replayed: false };
  }

  /** M6 rollback changes dispatch only; it never removes an admission/effect record. */
  rollback(action?: string): void {
    if (action) this.setCanonicalEnabled(action, false);
    else for (const name of this.actions.keys()) this.setCanonicalEnabled(name, false);
  }

  /** Rollback can be restored without altering the canonical result/revision. */
  restore(action: string): void {
    this.setCanonicalEnabled(action, true);
  }

  markDeprecated(action: string, deprecated = true): void {
    this.configure(action, { deprecated });
  }

  discoveryMarks(): readonly DiscoveryCompatibilityMark[] {
    return compatibilityDiscoveryMarks();
  }

  private key(input: RolloutDispatchInput): string {
    // Commands without an idempotency key are not silently deduplicated across intents.
    return `${input.owner_ref}\u0000${input.action}\u0000${input.idempotency_key ?? `digest:${input.payload_digest}`}`;
  }
}

export const FeatureFlagRollout = ApplicationRollout;

/** A rollback drill result is safe metadata and does not expose payloads or host paths. */
export type RollbackDrillResult = {
  preserved_revision: number;
  status: CanonicalResult['status'];
  reconcileable: boolean;
  external_submissions: number;
  outbox_replayed: number;
};

export function rollbackDrill(result: Pick<CanonicalResult, 'resource' | 'status' | 'recovery'>): RollbackDrillResult {
  return {
    preserved_revision: result.resource?.revision ?? 0,
    status: result.status,
    reconcileable: result.status === 'unknown' || result.status === 'reconcile_required' ? result.recovery.kind === 'reconcile' : true,
    external_submissions: 0,
    outbox_replayed: 0,
  };
}
