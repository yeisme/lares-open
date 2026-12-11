import type { ApplicationCommand, ApplicationSource, ApplicationSourceKind } from './contracts.js';

/** Context supplied by an adapter. It is metadata only: it never contains a repository or aggregate. */
export type ApplicationIdentityContext = {
  owner_ref?: unknown;
  owner?: unknown;
  actor_ref?: unknown;
  actor?: unknown;
  source?: unknown;
  source_kind?: unknown;
  client_ref?: unknown;
  request_ref?: unknown;
  request_id?: unknown;
  correlation_ref?: unknown;
  [key: string]: unknown;
};

export class ApplicationIdentityError extends Error {
  readonly code: 'identity_required' | 'identity_invalid' | 'not_found';
  constructor(code: ApplicationIdentityError['code'], message?: string) {
    super(message ?? code);
    this.name = 'ApplicationIdentityError';
    this.code = code;
  }
}

export type NormalizedApplicationIdentity = {
  owner_ref: string;
  actor_ref: string;
  source: ApplicationSource;
  correlation_ref: string;
};

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const sourceKind = (value: unknown): ApplicationSourceKind | undefined => value === 'http' || value === 'cli' || value === 'mcp' ? value : undefined;

/** Normalize and freeze the adapter boundary. Unknown adapter fields are intentionally ignored. */
export function normalizeApplicationIdentity(context: ApplicationIdentityContext): NormalizedApplicationIdentity {
  const owner_ref = text(context.owner_ref) ?? text(context.owner);
  const actor_ref = text(context.actor_ref) ?? text(context.actor);
  const kind = sourceKind(context.source_kind) ?? (context.source && typeof context.source === 'object' ? sourceKind((context.source as Record<string, unknown>).kind) : undefined);
  const client_ref = text(context.client_ref) ?? (context.source && typeof context.source === 'object' ? text((context.source as Record<string, unknown>).client_ref) : undefined);
  const request_ref = text(context.request_ref) ?? text(context.request_id) ?? (context.source && typeof context.source === 'object' ? text((context.source as Record<string, unknown>).request_ref) : undefined);
  const correlation_ref = text(context.correlation_ref) ?? request_ref;
  if (!owner_ref || !actor_ref) throw new ApplicationIdentityError('identity_required', 'owner and actor identity are required');
  if (!kind || !client_ref || !request_ref || !correlation_ref) throw new ApplicationIdentityError('identity_invalid', 'source and request correlation are required');
  return Object.freeze({ owner_ref, actor_ref, source: Object.freeze({ kind, client_ref, request_ref }), correlation_ref });
}

/** Build a command from normalized identity; adapters cannot provide aggregate handles. */
export function identityForCommand(context: ApplicationIdentityContext): Pick<ApplicationCommand, 'owner_ref' | 'actor_ref' | 'source'> & { correlation_ref: string } {
  const identity = normalizeApplicationIdentity(context);
  return { owner_ref: identity.owner_ref, actor_ref: identity.actor_ref, source: identity.source, correlation_ref: identity.correlation_ref };
}

/** Deliberately uniform for missing and foreign-owner resources. */
export function ownerNotFound<T = never>(): T {
  throw new ApplicationIdentityError('not_found', 'resource not found');
}

export function ownerScoped<T>(owner_ref: string, requested_owner_ref: string, read: () => T | null): T | null {
  if (owner_ref !== requested_owner_ref) return null;
  return read();
}

export function assertOwnerScope(owner_ref: string, requested_owner_ref: string): void {
  if (owner_ref !== requested_owner_ref) ownerNotFound();
}
