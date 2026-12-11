import {
  CANONICAL_RESULT_SCHEMA,
  CANONICAL_STATUS_FIXTURES,
  safeCanonicalError,
  type ApplicationErrorCode,
  type ApplicationResource,
  type CanonicalError,
  type CanonicalResult,
  type CanonicalStatus,
  type CanonicalOutcome,
  type RecoveryContract,
  type ResultEvents,
} from './contracts.js';

/**
 * The only input accepted by the public result builder.  Deliberately there is
 * no catch-all object, provider payload, prompt, credential, URL, or host path
 * field here.  Adapters must translate those values before crossing this
 * boundary (and normally discard them).
 */
export type CanonicalResultInput = {
  command_ref: string;
  action: string;
  status: CanonicalStatus;
  outcome?: CanonicalOutcome;
  resource?: ApplicationResource | null;
  receipt_ref?: string | null;
  events?: ResultEvents | null;
  error_code?: ApplicationErrorCode | null;
  recovery?: RecoveryContract;
  replayed?: boolean;
  accepted_at?: string;
  payload_digest?: string;
};

const statuses = new Set<CanonicalStatus>([
  'accepted', 'queued', 'running', 'succeeded', 'failed', 'unknown', 'replayed', 'reconcile_required',
]);

const safeRef = (value: string, fallback: string): string => {
  // Refs are opaque identifiers, not messages.  Refusing control characters,
  // prose, URLs, credentials, and host paths prevents the renderer from being
  // used as a secret/log injection sink.
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || /[\u0000-\u001f\u007f\s]/.test(value)) return fallback;
  if (/bearer|api[_-]?key|secret|password|token[=:]/i.test(value)) return fallback;
  if (/^(?:https?:)?\/\/|^(?:[A-Za-z]:[\\/]|\\\\|\/root\/|\/home\/|\/Users\/|\/private\/|\/tmp\/)/i.test(value)) return fallback;
  return value;
};

const defaultRecovery = (status: CanonicalStatus): RecoveryContract => {
  if (status === 'unknown' || status === 'reconcile_required') return { kind: 'reconcile', action: 'run.reconcile' };
  if (status === 'accepted' || status === 'queued' || status === 'running') return { kind: 'poll', action: 'application.poll' };
  return { kind: 'none' };
};

const defaultOutcome = (status: CanonicalStatus): CanonicalOutcome => {
  if (status === 'succeeded') return 'completed';
  if (status === 'failed') return 'invalid';
  if (status === 'unknown' || status === 'reconcile_required') return 'uncertain';
  return 'accepted';
};

/** Build a result from declared, transport-neutral fields only. */
export function buildCanonicalResult(input: CanonicalResultInput): CanonicalResult {
  const status = input.status;
  if (!statuses.has(status)) throw new Error('invalid canonical status');
  const recovery = input.recovery ?? defaultRecovery(status);
  const knownError = input.error_code && Object.prototype.hasOwnProperty.call({
    invalid_params: true, permission_denied: true, approval_denied: true, idempotency_conflict: true,
    transport_uncertain: true, effect_uncertain: true, worker_lost: true, dependency_unavailable: true, cursor_expired: true,
  }, input.error_code) ? input.error_code : null;
  const error: CanonicalError | null = knownError ? safeCanonicalError(knownError) : null;
  const result: CanonicalResult = {
    schema: CANONICAL_RESULT_SCHEMA,
    command_ref: safeRef(input.command_ref, 'cmd_unknown'),
    action: safeRef(input.action, 'unknown'),
    status,
    outcome: input.outcome ?? defaultOutcome(status),
    resource: input.resource ? {
      kind: safeRef(input.resource.kind, 'resource'),
      ref: safeRef(input.resource.ref, 'unknown'),
      revision: Number.isInteger(input.resource.revision) && input.resource.revision >= 0 ? input.resource.revision : 0,
    } : null,
    receipt_ref: input.receipt_ref == null ? null : safeRef(input.receipt_ref, 'receipt_unknown'),
    events: input.events ? {
      cursor: safeRef(input.events.cursor, 'cursor_unknown'),
      url: safeRef(input.events.url, '/v1/events'),
    } : null,
    error,
    recovery: { ...recovery },
    replayed: input.replayed === true || status === 'replayed',
    accepted_at: typeof input.accepted_at === 'string' && input.accepted_at ? input.accepted_at : new Date().toISOString(),
    ...(input.payload_digest ? { payload_digest: input.payload_digest } : {}),
  };
  // A result is a value object: callers cannot mutate the object later and
  // accidentally alter a receipt or a sibling transport response.
  return Object.freeze(result);
}

/**
 * Project an existing kernel result through the same allow-list.  This is used
 * at every adapter boundary, so an accidentally attached provider field can
 * never become part of an HTTP, CLI, or MCP surface.
 */
export function projectCanonicalResult(result: CanonicalResult): CanonicalResult {
  return buildCanonicalResult({
    command_ref: result.command_ref,
    action: result.action,
    status: result.status,
    outcome: result.outcome,
    resource: result.resource,
    receipt_ref: result.receipt_ref,
    events: result.events,
    error_code: result.error?.code ?? null,
    recovery: result.recovery,
    replayed: result.replayed,
    accepted_at: result.accepted_at,
    payload_digest: result.payload_digest,
  });
}

/** One deterministic fixture for every canonical status. */
export const CANONICAL_RESULT_FIXTURES: Readonly<Record<CanonicalStatus, CanonicalResult>> = Object.freeze(
  Object.fromEntries(CANONICAL_STATUS_FIXTURES.map((fixture) => [fixture.status, projectCanonicalResult(fixture)])) as Record<CanonicalStatus, CanonicalResult>,
);

export const canonicalResultForStatus = (status: CanonicalStatus): CanonicalResult => CANONICAL_RESULT_FIXTURES[status];

export function isCanonicalResult(value: unknown): value is CanonicalResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<CanonicalResult>;
  return result.schema === CANONICAL_RESULT_SCHEMA && typeof result.command_ref === 'string' && typeof result.action === 'string' && typeof result.status === 'string' && statuses.has(result.status as CanonicalStatus);
}
