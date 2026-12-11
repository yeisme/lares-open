import type { ApplicationCommand, CanonicalResult } from './contracts.js';
import type { ApplicationReceiptRecord, ApplicationRepositories } from './transaction.js';

/**
 * The application receipt table is the one and only durable idempotency store.
 * Its `(owner_ref, scope, idempotency_key)` unique index is deliberately used
 * here rather than introducing an application-specific replay table.
 */
export type IdempotencyReceipt = ApplicationReceiptRecord;
export type IdempotencyConflict = { code: 'idempotency_conflict'; message: string };
export type IdempotencyReservation =
  | { state: 'claimed' }
  | { state: 'replayed'; result: CanonicalResult }
  | { state: 'conflict' };

export type IdempotencyEffect = {
  event?: Parameters<ApplicationRepositories['events']['append']>[0];
  outbox?: Parameters<ApplicationRepositories['outbox']['enqueue']>[0];
  projection?: Parameters<ApplicationRepositories['projections']['put']>[0];
};

const replayStatus = (status: CanonicalResult['status']): CanonicalResult['status'] =>
  status === 'unknown' || status === 'reconcile_required' ? status : 'replayed';

/** Turn a stored canonical result into the public replay result without mutating it. */
export function replayCanonicalResult(result: CanonicalResult): CanonicalResult {
  return { ...result, status: replayStatus(result.status), replayed: true };
}

export function idempotencyConflictResult(command: ApplicationCommand, accepted_at: string): CanonicalResult {
  const recovery = { kind: 'ask_owner' as const, action: 'application.new_idempotency_key' };
  return {
    schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action,
    status: 'failed', outcome: 'invalid', resource: null, receipt_ref: null, events: null,
    error: {
      code: 'idempotency_conflict',
      message: 'The idempotency key was used with a different payload.',
      retryable: false, recovery,
    }, recovery, replayed: false, accepted_at,
  };
}

/**
 * Reserve a receipt before calling a handler. A conflict is always resolved by
 * reading the existing row; callers must never invoke their handler for either
 * `replayed` or `conflict`.
 */
export async function reserveIdempotency(
  repositories: Pick<ApplicationRepositories, 'receipts'>,
  command: ApplicationCommand,
  scope = command.action,
  placeholder?: CanonicalResult,
): Promise<IdempotencyReservation> {
  const key = command.idempotency.key;
  if (!key) return { state: 'claimed' };
  const existing = await repositories.receipts.find(command.owner_ref, scope, key);
  if (existing) {
    return existing.payload_digest === command.payload_digest
      ? { state: 'replayed', result: replayCanonicalResult(existing.result) }
      : { state: 'conflict' };
  }
  const reserved = await repositories.receipts.reserve({
    owner_ref: command.owner_ref, scope, idempotency_key: key,
    payload_digest: command.payload_digest,
    result: placeholder ?? pendingResult(command),
  });
  if (reserved) return { state: 'claimed' };
  // The unique index won a concurrent race. Re-read the canonical row and
  // apply the same digest decision; absence is a dependency uncertainty, not a
  // license to execute a second effect.
  const winner = await repositories.receipts.find(command.owner_ref, scope, key);
  if (!winner) return { state: 'conflict' };
  return winner.payload_digest === command.payload_digest
    ? { state: 'replayed', result: replayCanonicalResult(winner.result) }
    : { state: 'conflict' };
}

export async function completeIdempotency(
  repositories: Pick<ApplicationRepositories, 'receipts'>,
  command: ApplicationCommand,
  result: CanonicalResult,
  scope = command.action,
): Promise<void> {
  if (!command.idempotency.key) return;
  await repositories.receipts.complete({
    owner_ref: command.owner_ref, scope, idempotency_key: command.idempotency.key,
    payload_digest: command.payload_digest, result,
  });
}

/**
 * Execute a transaction-scoped write exactly once. The callback is not called
 * for a replay or conflict, so its event/outbox/effect writes cannot duplicate.
 * The caller owns the surrounding DB transaction; this helper only owns the
 * existing receipt row and the single write callback.
 */
export async function withIdempotency<T extends { result: CanonicalResult }>(
  repositories: Pick<ApplicationRepositories, 'receipts'>,
  command: ApplicationCommand,
  write: () => Promise<T>,
  options: { scope?: string; placeholder?: CanonicalResult } = {},
 ): Promise<T | { result: CanonicalResult; replayed: boolean; effects?: never }> {
  const reservation = await reserveIdempotency(repositories, command, options.scope, options.placeholder);
  if (reservation.state === 'replayed') return { result: reservation.result, replayed: true };
  if (reservation.state === 'conflict') return { result: idempotencyConflictResult(command, new Date().toISOString()), replayed: false };
  const written = await write();
  await completeIdempotency(repositories, command, written.result, options.scope);
  return written;
}

function pendingResult(command: ApplicationCommand): CanonicalResult {
  return {
    schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action,
    status: 'accepted', outcome: 'accepted', resource: null, receipt_ref: null, events: null,
    error: null, recovery: { kind: 'poll' }, replayed: false, accepted_at: new Date().toISOString(),
  };
}

/** Narrow helper for adapters which need to inspect a receipt without replaying it. */
export async function readIdempotency(
  repositories: Pick<ApplicationRepositories, 'receipts'>,
  owner_ref: string, action: string, key: string,
): Promise<IdempotencyReceipt | null> {
  return repositories.receipts.find(owner_ref, action, key);
}
