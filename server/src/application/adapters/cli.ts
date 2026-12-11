import type { CanonicalResult } from '../contracts.js';
import type { DispatcherRequest } from '../dispatcher.js';
import { cliExitCode, renderCliResult, type CliRenderMode } from '../renderers.js';
import { projectCanonicalResult } from '../result.js';

export type CliApplicationInput = {
  action: string;
  params?: Record<string, unknown>;
  owner_ref: string;
  actor_ref: string;
  request_ref?: string;
  idempotency_key?: string;
  confirm_digest?: string;
  expected_revision?: number;
  payload_digest?: string;
  mode?: CliRenderMode;
};

export type CliApplicationAdapterOptions = {
  dispatch: (request: DispatcherRequest) => Promise<CanonicalResult>;
};

export function cliModeFromFlags(flags: Record<string, unknown> = {}): CliRenderMode {
  if (flags.json === true) return 'json';
  if (flags.agent === true) return 'agent';
  if (flags.events === true) return 'events';
  if (flags.explain === true) return 'explain';
  return 'summary';
}

/** Parse only CLI protocol fields; dispatch is called once and output never polls. */
export function decodeCliApplicationCommand(input: CliApplicationInput): DispatcherRequest {
  const request_ref = input.request_ref ?? `cli_${Date.now()}`;
  return {
    action: input.action,
    params: input.params ?? {},
    identity: {
      owner_ref: input.owner_ref,
      actor_ref: input.actor_ref,
      source_kind: 'cli',
      client_ref: 'pa',
      request_ref,
      correlation_ref: request_ref,
    },
    idempotency_key: input.idempotency_key,
    confirm_digest: input.confirm_digest,
    expected_revision: input.expected_revision,
    payload_digest: input.payload_digest,
  };
}

export async function executeCliApplication(options: CliApplicationAdapterOptions, input: CliApplicationInput): Promise<{ result: CanonicalResult; stdout: string; exitCode: number }> {
  const result = projectCanonicalResult(await options.dispatch(decodeCliApplicationCommand(input)));
  return { result, stdout: renderCliResult(result, input.mode ?? 'summary'), exitCode: cliExitCode(result) };
}

export function createCliApplicationAdapter(options: CliApplicationAdapterOptions) {
  return { execute: (input: CliApplicationInput) => executeCliApplication(options, input) };
}
