import { randomUUID } from 'node:crypto';
import type { AssistantDb } from '../db/client.js';
import type { ActionDescriptor } from '../team-playbooks.js';
import {
  type ApplicationCommand, type CanonicalResult, type ApplicationResource, type RecoveryContract,
  safeCanonicalError, nextResourceRevision,
} from './contracts.js';
import { normalizeApplicationIdentity, type ApplicationIdentityContext, ownerNotFound } from './identity.js';
import { validateApplicationInput, checkApproval, checkPermission, checkRevision, type ValidatedApplicationInput } from './validation.js';
import { withApplicationReadTransaction, withApplicationTransaction, type ApplicationTransaction } from './transaction.js';

export type ApplicationHandlerContext = {
  tx: ApplicationTransaction;
  command: ApplicationCommand;
  descriptor: ActionDescriptor;
  input: ValidatedApplicationInput;
};
export type ApplicationHandlerResult = {
  resource?: ApplicationResource | null;
  receipt_ref?: string | null;
  status?: CanonicalResult['status'];
  outcome?: CanonicalResult['outcome'];
  event?: { event_type: string; aggregate_type: string; aggregate_ref: string; revision: number; data?: Record<string, unknown> };
  outbox?: { effect_id: string; run_ref?: string; effect_kind: string; payload?: Record<string, unknown>; data?: Record<string, unknown> };
  projection?: { name: string; version: number; state: Record<string, unknown> };
};
export type ApplicationHandler = (context: ApplicationHandlerContext) => Promise<ApplicationHandlerResult>;

export type DispatcherRequest = {
  action: string;
  params: Record<string, unknown>;
  identity: ApplicationIdentityContext;
  idempotency_key?: string;
  confirm_digest?: string | null;
  expected_revision?: number;
  payload_digest?: string;
};

export type DispatcherOptions = {
  db: AssistantDb;
  handlers?: Readonly<Record<string, ApplicationHandler>>;
  authorize?: (command: ApplicationCommand, descriptor: ActionDescriptor) => boolean | Promise<boolean>;
  approve?: (command: ApplicationCommand, descriptor: ActionDescriptor) => boolean | Promise<boolean>;
  /** Owner-scoped aggregate snapshot, called within the read/write transaction. */
  snapshot?: (context: { db: unknown; owner_ref: string; params: Record<string, unknown>; descriptor: ActionDescriptor }) => Promise<{ resource: ApplicationResource } | null>;
  now?: () => string;
};

const ref = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`;
const recovery = (kind: RecoveryContract['kind'], action?: string): RecoveryContract => ({ kind, ...(action ? { action } : {}) });

type DispatcherErrorCode = Parameters<typeof safeCanonicalError>[0] | 'action_not_found' | 'revision_conflict' | 'approval_digest_mismatch';

function errorResult(command: ApplicationCommand, code: DispatcherErrorCode, now: string): CanonicalResult {
  const base = code === 'revision_conflict' ? safeCanonicalError('invalid_params') : code === 'approval_digest_mismatch' ? safeCanonicalError('approval_denied') : code === 'action_not_found' ? safeCanonicalError('invalid_params') : safeCanonicalError(code);
  const recovery = code === 'revision_conflict' ? { kind: 'none' as const } : code === 'action_not_found' ? { kind: 'none' as const } : base.recovery;
  const error = { ...base, code, recovery, message: `The request could not be completed (${code.replaceAll('_', ' ')}).` } as CanonicalResult['error'];
  return { schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action, status: 'failed', outcome: code === 'permission_denied' || code === 'approval_denied' ? 'denied' : 'invalid', resource: null, receipt_ref: null, events: null, error, recovery, replayed: false, accepted_at: now };
}

function notFoundResult(command: ApplicationCommand, now: string): CanonicalResult {
  const error = safeCanonicalError('permission_denied');
  return { ...errorResult(command, 'permission_denied', now), error: { ...error, code: 'permission_denied', message: 'The requested resource was not found.', recovery: recovery('none') }, recovery: recovery('none') };
}

function commandFrom(request: DispatcherRequest, input: ValidatedApplicationInput): ApplicationCommand {
  const identity = normalizeApplicationIdentity(request.identity);
  return {
    schema: 'assistant.application_command.v1', command_ref: ref('cmd'), action: input.descriptor.action, action_version: input.descriptor.version,
    owner_ref: identity.owner_ref, actor_ref: identity.actor_ref, params: input.params, payload_digest: input.payload_digest,
    idempotency: { key: request.idempotency_key, required: input.descriptor.idempotency_required }, confirm_digest: input.confirm_digest ?? null, source: identity.source,
  };
}

function withCommandRef(command: ApplicationCommand, result: CanonicalResult, replayed = false): CanonicalResult {
  return { ...result, command_ref: command.command_ref, action: command.action, replayed };
}

function canonicalResultPlaceholder(command: ApplicationCommand, resource: ApplicationResource | null, accepted_at: string): CanonicalResult {
  return { schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action, status: 'accepted', outcome: 'accepted', resource, receipt_ref: null, events: null, error: null, recovery: recovery('poll'), replayed: false, accepted_at };
}

export class ApplicationDispatcher {
  constructor(private readonly options: DispatcherOptions) {}

  async dispatch(request: DispatcherRequest): Promise<CanonicalResult> {
    const now = this.options.now ?? (() => new Date().toISOString());
    let input: ValidatedApplicationInput;
    try { input = validateApplicationInput({ action: request.action, params: request.params, expected_revision: request.expected_revision, confirm_digest: request.confirm_digest, payload_digest: request.payload_digest }); }
    catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'action_not_found') return errorResult({ ...({ command_ref: ref('cmd'), action: request.action } as ApplicationCommand), accepted_at: now() } as ApplicationCommand, 'action_not_found', now());
      if (code === 'approval_digest_mismatch') return errorResult({ ...({ command_ref: ref('cmd'), action: request.action } as ApplicationCommand), accepted_at: now() } as ApplicationCommand, 'approval_digest_mismatch', now());
      if (code === 'revision_conflict') return errorResult({ ...({ command_ref: ref('cmd'), action: request.action } as ApplicationCommand), accepted_at: now() } as ApplicationCommand, 'revision_conflict', now());
      return errorResult({ ...({ command_ref: ref('cmd'), action: request.action } as ApplicationCommand), accepted_at: now() } as ApplicationCommand, 'invalid_params', now());
    }
    const command = commandFrom(request, input);
    if (input.descriptor.idempotency_required && !request.idempotency_key) return errorResult(command, 'invalid_params', now());
    try {
      if (this.options.authorize) checkPermission(await this.options.authorize(command, input.descriptor));
      if (this.options.approve) checkApproval(await this.options.approve(command, input.descriptor));
      return input.descriptor.read_only ? await this.read(command, input, now()) : await this.write(command, input, now());
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'permission_denied') return notFoundResult(command, now());
      if (code === 'approval_denied') return errorResult(command, 'approval_denied', now());
      if (code === 'revision_conflict') return errorResult(command, 'revision_conflict', now());
      throw error;
    }
  }

  private async read(command: ApplicationCommand, input: ValidatedApplicationInput, acceptedAt: string): Promise<CanonicalResult> {
    return await withApplicationReadTransaction(this.options.db, async (db) => {
      const snapshot = this.options.snapshot ? await this.options.snapshot({ db, owner_ref: command.owner_ref, params: command.params, descriptor: input.descriptor }) : null;
      if (!snapshot && this.options.snapshot) return notFoundResult(command, acceptedAt);
      if (snapshot) checkRevision(snapshot.resource.revision, input.expected_revision);
      const handler = this.options.handlers?.[input.descriptor.action];
      const result = handler ? await handler({ tx: undefined as never, command, descriptor: input.descriptor, input }) : { resource: snapshot?.resource ?? null, status: 'succeeded' as const, outcome: 'completed' as const };
      return { schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action, status: result.status ?? 'succeeded', outcome: result.outcome ?? 'completed', resource: result.resource ?? snapshot?.resource ?? null, receipt_ref: result.receipt_ref ?? null, events: null, error: null, recovery: recovery('none'), replayed: false, accepted_at: acceptedAt };
    });
  }

  private async write(command: ApplicationCommand, input: ValidatedApplicationInput, now: string): Promise<CanonicalResult> {
    return await withApplicationTransaction(this.options.db, command, async (tx) => {
      const existing = command.idempotency.key ? await tx.repositories.receipts.find(command.owner_ref, input.descriptor.action, command.idempotency.key) : null;
      if (existing) {
        if (existing.payload_digest !== command.payload_digest) return errorResult(command, 'idempotency_conflict', now);
        return withCommandRef(command, existing.result, true);
      }
      const snapshot = this.options.snapshot ? await this.options.snapshot({ db: tx.db, owner_ref: command.owner_ref, params: command.params, descriptor: input.descriptor }) : null;
      if (!snapshot && this.options.snapshot) return notFoundResult(command, now);
      if (snapshot) checkRevision(snapshot.resource.revision, input.expected_revision);
      const handler = this.options.handlers?.[input.descriptor.action];
      const placeholder = canonicalResultPlaceholder(command, snapshot?.resource ?? null, now);
      if (command.idempotency.key) {
        const reserved = await tx.repositories.receipts.reserve({ owner_ref: command.owner_ref, scope: input.descriptor.action, idempotency_key: command.idempotency.key, payload_digest: command.payload_digest, result: placeholder });
        if (!reserved) {
          const prior = await tx.repositories.receipts.find(command.owner_ref, input.descriptor.action, command.idempotency.key);
          if (prior?.payload_digest !== command.payload_digest) return errorResult(command, 'idempotency_conflict', now);
          return withCommandRef(command, prior?.result ?? placeholder, true);
        }
      }
      if (!handler) return placeholder;
      const result = await handler({ tx, command, descriptor: input.descriptor, input });
      const resource = result.resource ?? snapshot?.resource ?? null;
      if (input.expected_revision !== undefined && resource) checkRevision(snapshot?.resource.revision, input.expected_revision);
      const canonical: CanonicalResult = { schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action, status: result.status ?? 'accepted', outcome: result.outcome ?? 'accepted', resource, receipt_ref: result.receipt_ref ?? null, events: null, error: null, recovery: recovery(result.status === 'succeeded' ? 'none' : 'poll'), replayed: false, accepted_at: now };
      if (result.event) await tx.repositories.events.append({ owner_ref: command.owner_ref, event_type: result.event.event_type, aggregate_type: result.event.aggregate_type, aggregate_ref: result.event.aggregate_ref, correlation_ref: command.source.request_ref, causation_ref: command.command_ref, revision: result.event.revision, data: result.event.data ?? {} });
      if (result.outbox) await tx.repositories.outbox.enqueue({ effect_id: result.outbox.effect_id, owner_ref: command.owner_ref, run_ref: result.outbox.run_ref, effect_kind: result.outbox.effect_kind, payload: result.outbox.payload ?? {}, data: result.outbox.data, correlation_ref: command.source.request_ref });
      if (result.projection) await tx.repositories.projections.put(command.owner_ref, result.projection.name, result.projection.version, result.projection.state);
      if (command.idempotency.key) await tx.repositories.receipts.complete({ owner_ref: command.owner_ref, scope: input.descriptor.action, idempotency_key: command.idempotency.key, payload_digest: command.payload_digest, result: canonical });
      return canonical;
    });
  }
}

export const dispatchApplicationCommand = (options: DispatcherOptions, request: DispatcherRequest) => new ApplicationDispatcher(options).dispatch(request);
