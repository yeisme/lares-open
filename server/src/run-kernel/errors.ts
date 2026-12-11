export type RunKernelErrorCode = 'invalid_transition' | 'revision_conflict' | 'worker_fenced' | 'owner_not_found' | 'reconcile_required' | 'nested_transaction';

export const ERROR_RECOVERY_REGISTRY: Readonly<Record<RunKernelErrorCode, { retry: boolean; recovery: 'none' | 'refresh' | 'reconcile' }>> = {
  invalid_transition: { retry: false, recovery: 'none' },
  revision_conflict: { retry: false, recovery: 'refresh' },
  worker_fenced: { retry: false, recovery: 'reconcile' },
  owner_not_found: { retry: false, recovery: 'none' },
  reconcile_required: { retry: false, recovery: 'reconcile' },
  /** A transaction body asked for another transaction boundary; it must reuse the handed-in `tx`. */
  nested_transaction: { retry: false, recovery: 'none' },
};

export class RunKernelError extends Error {
  readonly name = 'RunKernelError';
  readonly recovery: (typeof ERROR_RECOVERY_REGISTRY)[RunKernelErrorCode];
  constructor(readonly code: RunKernelErrorCode, messageOrCode: string = code) {
    super(messageOrCode);
    this.recovery = ERROR_RECOVERY_REGISTRY[code];
  }
}
