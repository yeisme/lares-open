import type {
  ApplicationCommand, ApplicationErrorCode, CanonicalResult, RecoveryContract,
} from './contracts.js';

/** Failures whose external effect may have happened are never ordinary failures. */
export type UncertainFailure =
  | 'timeout'
  | 'transport_interruption'
  | 'worker_loss'
  | 'process_restart'
  | 'effect_uncertain';

export type RecoveryHintCode =
  | 'cursor_expired'
  | 'dependency_unavailable'
  | 'approval_feedback'
  | 'kill_switch';

export type SafeRecoveryHint = {
  code: RecoveryHintCode;
  message: string;
  retryable: boolean;
  recovery: RecoveryContract;
  /** Optional feedback is an owner-authored, already redacted summary. */
  feedback?: string;
};

const uncertainCode: Record<UncertainFailure, 'transport_uncertain' | 'effect_uncertain' | 'worker_lost'> = {
  timeout: 'transport_uncertain',
  transport_interruption: 'transport_uncertain',
  worker_loss: 'worker_lost',
  process_restart: 'effect_uncertain',
  effect_uncertain: 'effect_uncertain',
};

/** Exact recovery contract for every uncertain boundary. */
export const UNCERTAIN_FAILURES: Readonly<Record<UncertainFailure, {
  code: 'transport_uncertain' | 'effect_uncertain' | 'worker_lost';
  status: 'unknown' | 'reconcile_required';
  retryable: false;
  recovery: 'reconcile';
}>> = Object.freeze(Object.fromEntries(
  Object.entries(uncertainCode).map(([failure, code]) => [failure, {
    code, status: failure === 'process_restart' ? 'reconcile_required' : 'unknown',
    retryable: false, recovery: 'reconcile',
  }]),
) as Record<UncertainFailure, {
  code: 'transport_uncertain' | 'effect_uncertain' | 'worker_lost';
  status: 'unknown' | 'reconcile_required'; retryable: false; recovery: 'reconcile';
}>);

const safeText = (value: string): string => value
  .replaceAll(/https?:\/\/[^\s]+/gi, '[redacted-url]')
  .replaceAll(/(?:api[_-]?key|token|secret|password)\s*[:=]\s*[^\s]+/gi, '[redacted-secret]')
  .replaceAll(/(?:^|[\s])\/(?:home|Users|private|tmp)\/[^\s]+/g, ' [redacted-path]')
  .replaceAll(/[A-Za-z]:\\[^\s]+/g, '[redacted-path]')
  .slice(0, 2000);

const safeMessages: Record<RecoveryHintCode, string> = {
  cursor_expired: 'The event cursor expired; fetch a fresh snapshot before continuing.',
  dependency_unavailable: 'A required dependency is unavailable; poll for readiness before continuing.',
  approval_feedback: 'Approval was declined; review the owner feedback before requesting approval again.',
  kill_switch: 'Execution is paused by a safety switch; ask the owner before continuing.',
};

/** Build a transport-safe hint. Never pass provider errors, prompts, keys or URLs here. */
export function recoveryHint(code: RecoveryHintCode, options: { feedback?: string } = {}): SafeRecoveryHint {
  const recovery: RecoveryContract = code === 'cursor_expired'
    ? { kind: 'none', action: 'events.fetch_latest' }
    : code === 'dependency_unavailable'
      ? { kind: 'poll', action: 'application.poll', retry_after_ms: 1000 }
      : code === 'approval_feedback'
        ? { kind: 'ask_owner', action: 'approval.request' }
        : { kind: 'ask_owner', action: 'safety.kill_switch' };
  // Feedback is deliberately constrained to the owner-provided safe channel;
  // no upstream payload is accepted by this API.
  return {
    code, message: safeMessages[code], retryable: code === 'dependency_unavailable', recovery,
    ...(options.feedback ? { feedback: safeText(options.feedback) } : {}),
  };
}

export function uncertainRecovery(failure: UncertainFailure): RecoveryContract {
  return { kind: 'reconcile', action: 'run.reconcile' };
}

/** Unknown is intentionally not retryable, even when a caller asks for retry. */
export function isRetryAllowed(result: Pick<CanonicalResult, 'status' | 'error'>): boolean {
  if (result.status === 'unknown' || result.status === 'reconcile_required') return false;
  if (result.error?.code === 'transport_uncertain' || result.error?.code === 'effect_uncertain' || result.error?.code === 'worker_lost') return false;
  return result.error?.retryable === true;
}

export type UncertainResultOptions = {
  accepted_at?: string;
  resource?: CanonicalResult['resource'];
  receipt_ref?: string | null;
  events?: CanonicalResult['events'];
};

/**
 * Convert timeout, interruption, worker loss and restart into a canonical
 * unknown result. This function has no retry branch by design.
 */
export function uncertainResult(
  command: Pick<ApplicationCommand, 'command_ref' | 'action'>,
  failure: UncertainFailure,
  options: UncertainResultOptions = {},
): CanonicalResult {
  const policy = UNCERTAIN_FAILURES[failure];
  const recovery = uncertainRecovery(failure);
  const error = {
    code: policy.code as ApplicationErrorCode,
    message: `The request outcome is uncertain (${policy.code.replaceAll('_', ' ')}).`,
    retryable: false,
    recovery,
  };
  return {
    schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action,
    status: policy.status, outcome: 'uncertain', resource: options.resource ?? null,
    receipt_ref: options.receipt_ref ?? null, events: options.events ?? null, error, recovery,
    replayed: false, accepted_at: options.accepted_at ?? new Date().toISOString(),
  };
}

/** A safe result for the four non-uncertain recovery hints. */
export function recoveryHintResult(
  command: Pick<ApplicationCommand, 'command_ref' | 'action'>,
  code: RecoveryHintCode,
  options: { accepted_at?: string; feedback?: string } = {},
): CanonicalResult {
  const hint = recoveryHint(code, options);
  const errorCode: ApplicationErrorCode = code === 'approval_feedback' ? 'approval_denied' : code === 'kill_switch' ? 'dependency_unavailable' : code;
  const error = { code: errorCode, message: hint.message, retryable: hint.retryable, recovery: hint.recovery };
  return {
    schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action,
    status: 'failed', outcome: code === 'approval_feedback' ? 'denied' : 'invalid', resource: null,
    receipt_ref: null, events: null, error, recovery: hint.recovery, replayed: false,
    accepted_at: options.accepted_at ?? new Date().toISOString(),
  };
}

/** Guard used by settle/retry adapters: uncertain work may only be reconciled. */
export function assertReconcileOnly(result: Pick<CanonicalResult, 'status'>): void {
  if (result.status === 'unknown' || result.status === 'reconcile_required') {
    throw new Error('reconcile_required');
  }
}
