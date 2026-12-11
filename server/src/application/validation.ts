import { resolveActionAlias, type ActionDescriptor } from '../team-playbooks.js';
import {
  APPLICATION_ERROR_REGISTRY, applicationPayloadDigest, normalizeApplicationParams, assertResourceRevision,
  type ApplicationCommand, type ApplicationErrorCode, type ApplicationErrorRecovery,
} from './contracts.js';

export class ApplicationValidationError extends Error {
  readonly code: ApplicationErrorCode | 'action_not_found' | 'revision_conflict' | 'approval_digest_mismatch';
  readonly recovery: ApplicationErrorRecovery;
  constructor(code: ApplicationValidationError['code'], recovery?: ApplicationErrorRecovery) {
    super(code);
    this.name = 'ApplicationValidationError';
    this.code = code;
    this.recovery = recovery ?? APPLICATION_ERROR_REGISTRY[code as ApplicationErrorCode] ?? { retry: false, recovery: 'none' };
  }
}

export type ValidationInput = {
  action: string;
  params: Record<string, unknown>;
  expected_revision?: number;
  confirm_digest?: string | null;
  payload_digest?: string;
};

export type ValidatedApplicationInput = {
  descriptor: ActionDescriptor;
  params: Record<string, unknown>;
  payload_digest: string;
  expected_revision?: number;
  confirm_digest: string | null;
};

const invalid = (): never => { throw new ApplicationValidationError('invalid_params'); };

function validateValue(value: unknown, schema: Record<string, unknown>, key: string): void {
  if (!schema || Object.keys(schema).length === 0) return;
  const type = schema.type;
  if (type === 'string' && typeof value !== 'string') invalid();
  if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) invalid();
  if (type === 'integer' && (!Number.isInteger(value))) invalid();
  if (type === 'boolean' && typeof value !== 'boolean') invalid();
  if (type === 'array' && !Array.isArray(value)) invalid();
  if (type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) invalid();
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) invalid();
  if (typeof schema.minLength === 'number' && typeof value === 'string' && value.length < schema.minLength) invalid();
  if (typeof schema.maxLength === 'number' && typeof value === 'string' && value.length > schema.maxLength) invalid();
  if (schema.items && Array.isArray(value)) for (const item of value) validateValue(item, schema.items as Record<string, unknown>, key);
}

export function resolveApplicationAction(action: string): ActionDescriptor {
  const descriptor = resolveActionAlias(action);
  if (!descriptor) throw new ApplicationValidationError('action_not_found');
  return descriptor;
}

export function validateApplicationInput(input: ValidationInput): ValidatedApplicationInput {
  const descriptor = resolveApplicationAction(input.action);
  let params: Record<string, unknown>;
  try { params = normalizeApplicationParams(input.params, descriptor.params_schema); } catch { return invalid(); }
  const schema = descriptor.params_schema;
  const required = Array.isArray(schema.required) ? schema.required : descriptor.required_params;
  for (const key of required) if (!(key in params)) invalid();
  const properties = (schema.properties && typeof schema.properties === 'object' ? schema.properties : {}) as Record<string, unknown>;
  if (schema.additionalProperties === false) for (const key of Object.keys(params)) if (!(key in properties)) invalid();
  for (const [key, value] of Object.entries(params)) if (properties[key] && typeof properties[key] === 'object') validateValue(value, properties[key] as Record<string, unknown>, key);
  if (input.expected_revision !== undefined && (!Number.isInteger(input.expected_revision) || input.expected_revision < 0)) invalid();
  const payload_digest = applicationPayloadDigest(params, descriptor.params_schema);
  if (input.payload_digest !== undefined && input.payload_digest !== payload_digest) invalid();
  if (descriptor.approval.confirm_digest && input.confirm_digest !== payload_digest) throw new ApplicationValidationError('approval_digest_mismatch');
  return { descriptor, params, payload_digest, expected_revision: input.expected_revision, confirm_digest: input.confirm_digest ?? null };
}

export function checkRevision(current: number | undefined, expected: number | undefined): void {
  try { assertResourceRevision(current, expected); } catch (error) {
    if (error instanceof Error && error.message === 'revision_conflict') throw new ApplicationValidationError('revision_conflict');
    throw new ApplicationValidationError('invalid_params');
  }
}

export function checkPermission(allowed: boolean): void {
  if (!allowed) throw new ApplicationValidationError('permission_denied');
}

export function checkApproval(allowed: boolean): void {
  if (!allowed) throw new ApplicationValidationError('approval_denied');
}
