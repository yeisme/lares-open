import { digestOf } from '../contracts/lares-bot.js';
import { APPLICATION_COMMAND_SCHEMA, applicationPayloadDigest, type ApplicationCommand, type ApplicationErrorCode, type CanonicalResult } from './contracts.js';
import type { DispatcherRequest } from './dispatcher.js';
import { normalizeApplicationIdentity } from './identity.js';
import { resolveApplicationAction, validateApplicationInput } from './validation.js';
import { buildCanonicalResult, projectCanonicalResult } from './result.js';

export type CanonicalEffect = (request: DispatcherRequest, command: ApplicationCommand) => Promise<CanonicalResult>;
export type CanonicalPortOptions = { now?: () => string };
type Receipt = { digest: string; result: CanonicalResult };

/** Small transport-neutral boundary shared by HTTP, CLI, and MCP. */
export class CanonicalApplicationPort {
  private readonly receipts = new Map<string, Receipt>();
  private readonly now: () => string;

  constructor(options: CanonicalPortOptions = {}) { this.now = options.now ?? (() => new Date().toISOString()); }

  digest(request: DispatcherRequest): string {
    const descriptor = resolveApplicationAction(request.action);
    return applicationPayloadDigest(request.params, descriptor.params_schema);
  }

  async execute(request: DispatcherRequest, effect: CanonicalEffect, receiptOwner: 'application' | 'effect' = 'application'): Promise<CanonicalResult> {
    const command = this.command(request);
    const descriptor = resolveApplicationAction(command.action);
    if (descriptor.idempotency_required && !command.idempotency.key) return this.failure(command, 'invalid_params');
    const scope = receiptOwner === 'application' && command.idempotency.key ? `${command.owner_ref}:${command.action}:${command.idempotency.key}` : undefined;
    if (scope) {
      const prior = this.receipts.get(scope);
      if (prior) {
        if (prior.digest !== command.payload_digest) return this.failure(command, 'idempotency_conflict');
        return projectCanonicalResult({ ...prior.result, replayed: true, status: prior.result.status === 'succeeded' ? 'replayed' : prior.result.status });
      }
    }
    const result = projectCanonicalResult(await effect(request, command));
    const canonical = projectCanonicalResult({ ...result, command_ref: command.command_ref, action: command.action, payload_digest: command.payload_digest, accepted_at: result.accepted_at || this.now() });
    if (scope) this.receipts.set(scope, { digest: command.payload_digest, result: canonical });
    return canonical;
  }

  private command(request: DispatcherRequest): ApplicationCommand {
    const identity = normalizeApplicationIdentity(request.identity);
    const descriptor = resolveApplicationAction(request.action);
    const input = validateApplicationInput({ action: descriptor.action, params: request.params, expected_revision: request.expected_revision, confirm_digest: request.confirm_digest, payload_digest: request.payload_digest });
    const commandDigest = digestOf({ action: descriptor.action, params: input.params });
    return { schema: APPLICATION_COMMAND_SCHEMA, command_ref: `cmd_${commandDigest.slice(7, 23)}`, action: descriptor.action, action_version: descriptor.action_version, owner_ref: identity.owner_ref, actor_ref: identity.actor_ref, params: input.params, payload_digest: input.payload_digest, idempotency: { key: request.idempotency_key, required: descriptor.idempotency_required }, confirm_digest: request.confirm_digest ?? null, source: identity.source };
  }

  private failure(command: ApplicationCommand, code: ApplicationErrorCode): CanonicalResult {
    return buildCanonicalResult({ command_ref: command.command_ref, action: command.action, status: 'failed', outcome: code === 'permission_denied' || code === 'approval_denied' ? 'denied' : 'invalid', error_code: code, payload_digest: command.payload_digest, accepted_at: this.now() });
  }
}

const ports = new WeakMap<object, CanonicalApplicationPort>();
export function applicationPortFor(owner: object): CanonicalApplicationPort {
  const existing = ports.get(owner);
  if (existing) return existing;
  const created = new CanonicalApplicationPort();
  ports.set(owner, created);
  return created;
}

export function canonicalDigestForEntry(entry: { action: string; params?: Record<string, unknown>; body?: Record<string, unknown>; args?: Record<string, unknown> }): string {
  const descriptor = resolveApplicationAction(entry.action);
  return applicationPayloadDigest(entry.params ?? entry.body ?? entry.args ?? {}, descriptor.params_schema);
}
