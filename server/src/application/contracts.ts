import {
  canonicalJson,
  digestOf,
} from '../contracts/lares-bot.js';
import { ERROR_RECOVERY_REGISTRY, type RunKernelErrorCode } from '../run-kernel/errors.js';

export const APPLICATION_COMMAND_SCHEMA = 'assistant.application_command.v1' as const;
export const CANONICAL_RESULT_SCHEMA = 'assistant.canonical_result.v1' as const;

export const APPLICATION_COMMAND_VERSION = 'v1' as const;
export const RESOURCE_REVISION_RULE = 'monotonic_non_decreasing' as const;

export type ApplicationSourceKind = 'http' | 'cli' | 'mcp';
export type CanonicalStatus =
  | 'accepted' | 'queued' | 'running' | 'succeeded'
  | 'failed' | 'unknown' | 'replayed' | 'reconcile_required';
export type CanonicalOutcome = 'accepted' | 'completed' | 'denied' | 'invalid' | 'uncertain' | null;
export type RecoveryKind = 'poll' | 'reconcile' | 'ask_owner' | 'none';

export interface ApplicationSource {
  kind: ApplicationSourceKind;
  client_ref: string;
  request_ref: string;
}

export interface ApplicationIdempotency {
  key?: string;
  required: boolean;
}

export interface ApplicationCommand<TParams extends Record<string, unknown> = Record<string, unknown>> {
  schema: typeof APPLICATION_COMMAND_SCHEMA;
  command_ref: string;
  action: string;
  action_version: string;
  owner_ref: string;
  actor_ref: string;
  params: TParams;
  payload_digest: string;
  idempotency: ApplicationIdempotency;
  confirm_digest: string | null;
  source: ApplicationSource;
}

export interface ApplicationResource {
  kind: string;
  ref: string;
  revision: number;
}

export interface ResultEvents {
  cursor: string;
  url: string;
}

export interface RecoveryContract {
  kind: RecoveryKind;
  action?: string;
  retry_after_ms?: number;
}

export const APPLICATION_ERROR_CODES = [
  'invalid_params', 'permission_denied', 'approval_denied', 'idempotency_conflict',
  'transport_uncertain', 'effect_uncertain', 'worker_lost', 'dependency_unavailable', 'cursor_expired',
] as const;
export type ApplicationErrorCode = (typeof APPLICATION_ERROR_CODES)[number];

/** The result error deliberately has no raw provider, prompt, key, URL, or path fields. */
export interface CanonicalError {
  code: ApplicationErrorCode;
  message: string;
  retryable: boolean;
  recovery: RecoveryContract;
  evidence_ref?: string;
}

export interface CanonicalResult {
  schema: typeof CANONICAL_RESULT_SCHEMA;
  command_ref: string;
  action: string;
  status: CanonicalStatus;
  outcome: CanonicalOutcome;
  resource: ApplicationResource | null;
  receipt_ref: string | null;
  events: ResultEvents | null;
  error: CanonicalError | null;
  recovery: RecoveryContract;
  replayed: boolean;
  accepted_at: string;
  /** Digest of normalized action parameters shared by every transport. */
  payload_digest?: string;
}

export type ApplicationErrorRecovery = {
  retry: boolean;
  recovery: RecoveryKind;
};

const applicationRecovery = (recovery: RecoveryKind, retry = false): ApplicationErrorRecovery => ({ retry, recovery });

/** Stable application errors. Run-kernel errors are composed below, not redefined here. */
export const APPLICATION_ERROR_REGISTRY: Readonly<Record<ApplicationErrorCode, ApplicationErrorRecovery>> = {
  invalid_params: applicationRecovery('none'),
  permission_denied: applicationRecovery('ask_owner'),
  approval_denied: applicationRecovery('ask_owner'),
  idempotency_conflict: applicationRecovery('ask_owner'),
  transport_uncertain: applicationRecovery('reconcile'),
  effect_uncertain: applicationRecovery('reconcile'),
  worker_lost: applicationRecovery('reconcile'),
  dependency_unavailable: applicationRecovery('poll', true),
  cursor_expired: applicationRecovery('none'),
};

/** A single public view of application and the existing Run-only recovery registry. */
export const CONTROL_PLANE_ERROR_REGISTRY = Object.freeze({
  ...APPLICATION_ERROR_REGISTRY,
  ...Object.fromEntries(Object.entries(ERROR_RECOVERY_REGISTRY as Record<string, { retry: boolean; recovery: string }>).map(([code, policy]) => [
    code,
    { retry: policy.retry, recovery: policy.recovery === 'refresh' ? 'poll' : policy.recovery },
  ])),
}) as Readonly<Record<ApplicationErrorCode | RunKernelErrorCode, ApplicationErrorRecovery>>;

export const CANONICAL_STATUS_FIXTURES: readonly CanonicalResult[] = [
  'accepted', 'queued', 'running', 'succeeded', 'failed', 'unknown', 'replayed', 'reconcile_required',
].map((status, index) => ({
  schema: CANONICAL_RESULT_SCHEMA,
  command_ref: `cmd_fixture_${status}`,
  action: 'run.start',
  status: status as CanonicalStatus,
  outcome: status === 'succeeded' ? 'completed' : status === 'unknown' || status === 'reconcile_required' ? 'uncertain' : status === 'failed' ? 'invalid' : status === 'replayed' ? 'accepted' : 'accepted',
  resource: { kind: 'run', ref: `run_fixture_${index}`, revision: index + 1 },
  receipt_ref: status === 'succeeded' ? 'receipt_fixture_1' : null,
  events: { cursor: `cur_fixture_${index}`, url: `/v1/runs/run_fixture_${index}/events` },
  error: null,
  recovery: { kind: status === 'unknown' || status === 'reconcile_required' ? 'reconcile' : status === 'accepted' || status === 'queued' || status === 'running' ? 'poll' : 'none', ...(status === 'unknown' || status === 'reconcile_required' ? { action: 'run.reconcile' } : {}) },
  replayed: status === 'replayed',
  accepted_at: '2026-11-13T00:00:00.000Z',
}));

export const APPLICATION_ERROR_FIXTURES: readonly CanonicalError[] = APPLICATION_ERROR_CODES.map((code) => ({
  code,
  message: `Safe ${code.replaceAll('_', ' ')} message.`,
  retryable: code === 'dependency_unavailable',
  recovery: {
    kind: code === 'transport_uncertain' || code === 'effect_uncertain' || code === 'worker_lost' ? 'reconcile' : code === 'permission_denied' || code === 'approval_denied' || code === 'idempotency_conflict' ? 'ask_owner' : code === 'dependency_unavailable' ? 'poll' : 'none',
    ...(code === 'transport_uncertain' || code === 'effect_uncertain' || code === 'worker_lost' ? { action: 'run.reconcile' } : {}),
  },
}));

/** Normalize only declared fields and apply schema defaults before hashing. */
export function normalizeApplicationParams(
  params: Record<string, unknown>,
  schema?: Record<string, unknown>,
): Record<string, unknown> {
  const properties = (schema?.properties && typeof schema.properties === 'object' ? schema.properties : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const unknown = Object.keys(params).filter((key) => Object.keys(properties).length > 0 && !(key in properties));
  if (unknown.length > 0) throw new Error(`invalid_params: undeclared parameter ${unknown.sort()[0]}`);
  for (const key of Object.keys(properties).sort()) {
    const value = params[key];
    const property = properties[key];
    if (value !== undefined) out[key] = value;
    else if (property && typeof property === 'object' && 'default' in property) out[key] = (property as { default: unknown }).default;
  }
  // Catalog schemas may be legacy and omit properties; preserve declared legacy parameters in sorted order.
  if (Object.keys(properties).length === 0) {
    for (const key of Object.keys(params).sort()) if (params[key] !== undefined) out[key] = params[key];
  }
  return out;
}

export function assertResourceRevision(current: number | undefined, expected: number | undefined): void {
  if (current !== undefined && (!Number.isInteger(current) || current < 0)) throw new Error('invalid_params: resource revision must be a non-negative integer');
  if (expected !== undefined && (!Number.isInteger(expected) || expected < 0)) throw new Error('invalid_params: expected revision must be a non-negative integer');
  if (current !== undefined && expected !== undefined && current !== expected) throw new Error('revision_conflict');
}

export function nextResourceRevision(previous: number | undefined): number {
  if (previous !== undefined && (!Number.isInteger(previous) || previous < 0)) throw new Error('invalid_params: resource revision must be a non-negative integer');
  return (previous ?? 0) + 1;
}

export function createApplicationCommand<TParams extends Record<string, unknown>>(
  input: Omit<ApplicationCommand<TParams>, 'schema' | 'payload_digest'> & { payload_digest?: string },
  params_schema?: Record<string, unknown>,
): ApplicationCommand<TParams> {
  const params = normalizeApplicationParams(input.params, params_schema) as TParams;
  const payload_digest = applicationPayloadDigest(params, params_schema);
  if (input.payload_digest !== undefined && input.payload_digest !== payload_digest) throw new Error('invalid_params: payload digest mismatch');
  return { ...input, schema: APPLICATION_COMMAND_SCHEMA, params, payload_digest };
}

export function applicationPayloadDigest(params: Record<string, unknown>, schema?: Record<string, unknown>): string {
  return digestOf(normalizeApplicationParams(params, schema));
}

/** Construct a result error from a registry entry without accepting upstream error text. */
export function safeCanonicalError(code: ApplicationErrorCode, evidence_ref?: string): CanonicalError {
  const policy = APPLICATION_ERROR_REGISTRY[code];
  const recovery: RecoveryContract = {
    kind: policy.recovery,
    ...(policy.recovery === 'reconcile' ? { action: 'run.reconcile' } : {}),
  };
  return {
    code,
    message: `The request could not be completed (${code.replaceAll('_', ' ')}).`,
    retryable: policy.retry,
    recovery,
    ...(evidence_ref ? { evidence_ref } : {}),
  };
}

/** Three adapters may pass body/params/args, but they all hash this same normalized value. */
export function payloadDigestFromEntry(entry: { body?: Record<string, unknown>; params?: Record<string, unknown>; args?: Record<string, unknown> }, schema?: Record<string, unknown>): string {
  return applicationPayloadDigest(entry.body ?? entry.params ?? entry.args ?? {}, schema);
}

export { canonicalJson };

export const CANONICAL_RESULT_FORBIDDEN_KEYS = Object.freeze([
  'key', 'provider_payload', 'raw_prompt', 'prompt', 'absolute_host_path', 'host_path', 'raw_error', 'upstream_url',
] as const);
