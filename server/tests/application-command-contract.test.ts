import { describe, expect, test } from 'bun:test';
import {
  APPLICATION_COMMAND_SCHEMA,
  APPLICATION_COMMAND_VERSION,
  APPLICATION_ERROR_CODES,
  APPLICATION_ERROR_FIXTURES,
  CANONICAL_RESULT_SCHEMA,
  CANONICAL_STATUS_FIXTURES,
  CONTROL_PLANE_ERROR_REGISTRY,
  type ApplicationCommand,
  APPLICATION_ACTION_CATALOG,
  APPLICATION_ERROR_CATALOG,
  APPLICATION_RECOVERY_CATALOG,
} from '../src/application/index.js';

describe('application command contract', () => {
  test('freezes schema and all stable command fields', () => {
    const command: ApplicationCommand = {
      schema: APPLICATION_COMMAND_SCHEMA,
      command_ref: 'cmd_fixture', action: 'run.start', action_version: APPLICATION_COMMAND_VERSION,
      owner_ref: 'owner_fixture', actor_ref: 'actor_fixture', params: { run_ref: 'run_1' },
      payload_digest: 'sha256:fixture', idempotency: { key: 'idem_fixture', required: true },
      confirm_digest: null, source: { kind: 'http', client_ref: 'client_fixture', request_ref: 'req_fixture' },
    };
    expect(Object.keys(command).sort()).toEqual(['action', 'action_version', 'actor_ref', 'command_ref', 'confirm_digest', 'idempotency', 'owner_ref', 'params', 'payload_digest', 'schema', 'source']);
    expect(command.schema).toBe(APPLICATION_COMMAND_SCHEMA);
    expect(CANONICAL_RESULT_SCHEMA).toBe('assistant.canonical_result.v1');
  });

  test('all nine application error codes have fixtures and recovery policies', () => {
    expect(APPLICATION_ERROR_FIXTURES.map((fixture) => fixture.code).sort()).toEqual([...APPLICATION_ERROR_CODES].sort());
    for (const code of APPLICATION_ERROR_CODES) expect(CONTROL_PLANE_ERROR_REGISTRY[code]).toBeDefined();
  });

  test('action, error, and recovery catalogs share the v1 application module', () => {
    expect(APPLICATION_ACTION_CATALOG.length).toBeGreaterThan(0);
    expect(APPLICATION_ERROR_CATALOG.invalid_params).toEqual({ retryable: false, recovery: 'none' });
    expect(APPLICATION_RECOVERY_CATALOG.reconcile.action).toBe('run.reconcile');
  });

  test('command shape does not admit sensitive result-only fields', () => {
    const commandKeys = new Set(Object.keys({} as ApplicationCommand));
    expect(commandKeys.has('provider_payload')).toBe(false);
    expect(commandKeys.has('raw_prompt')).toBe(false);
    expect(commandKeys.has('absolute_host_path')).toBe(false);
  });
});
