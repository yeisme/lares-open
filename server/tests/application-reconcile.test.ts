import { describe, expect, test } from 'bun:test';
import { ApplicationReconciler } from '../src/application/reconcile.js';
import type { ReconcilePort } from '../src/run-kernel/ports.js';
import { InMemoryReconcileEvidenceRepository, InMemoryRunAuditPort } from '../src/run-kernel/memory.js';

const base = { owner_ref: 'owner-a', run_ref: 'run-a', command_ref: 'cmd-a', payload_digest: 'sha256:a', revision: 3, action: 'run.start' } as const;
const inspect = (outcome: 'insufficient' | 'no_effect_proven' | 'effect_confirmed'): ReconcilePort => ({ inspect: async (input) => ({ ...input, outcome, opaque_refs: input.opaque_refs, ...(outcome === 'no_effect_proven' ? { reason: 'authoritative absence' } : {}) }) });

describe('application reconcile', () => {
  test('missing evidence remains insufficient and is audited', async () => {
    const evidence = new InMemoryReconcileEvidenceRepository(); const audit = new InMemoryRunAuditPort();
    const result = await new ApplicationReconciler({ reconcile: inspect('insufficient'), evidence, audit }).reconcile(base);
    expect(result.outcome).toBe('insufficient'); expect(result.status).toBe('unknown');
    expect(result.evidence.outcome).toBe('insufficient'); expect(await evidence.read('run-a', 'owner-a')).toHaveLength(1); expect(audit.entries.at(-1)?.action).toBe('application.reconciled');
  });

  test('altered evidence identity is refused before settlement', async () => {
    let inspected = false;
    const result = await new ApplicationReconciler({ reconcile: { inspect: async (input) => { inspected = true; return { ...input, command_ref: 'different-command', outcome: 'effect_confirmed', opaque_refs: [] }; } } }).reconcile(base);
    expect(result.error?.code).toBe('reconcile_identity_conflict'); expect(result.status).toBe('reconcile_required'); expect(inspected).toBe(true);
  });

  test('no-effect evidence permits exactly one replacement with a new key', async () => {
    const calls: string[] = [];
    const result = await new ApplicationReconciler({
      reconcile: inspect('no_effect_proven'),
      create_new_command: ({ idempotency_key }) => { calls.push(idempotency_key); return { schema: 'assistant.application_command.v1', command_ref: 'cmd-new', action: 'run.start', action_version: 'v1', owner_ref: 'owner-a', actor_ref: 'actor-a', params: {}, payload_digest: 'sha256:new', idempotency: { required: true, key: idempotency_key }, confirm_digest: null, source: { kind: 'cli', client_ref: 'test', request_ref: 'reconcile' } }; },
    }).reconcile({ ...base, opaque_refs: ['opaque-a'], create_new_command: true });
    expect(result.outcome).toBe('no_effect_proven'); expect(result.new_command?.command_ref).toBe('cmd-new'); expect(result.new_command?.idempotency.key).not.toBe('old-key'); expect(calls).toHaveLength(1);
  });
});
