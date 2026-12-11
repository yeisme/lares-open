import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { withApplicationTransaction } from '../src/application/transaction.js';
import { createApplicationCommand } from '../src/application/contracts.js';

describe('application transaction seam', () => {
  test('rolls back receipt, event, outbox, and projection together', async () => {
    const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db);
    try {
      const command = createApplicationCommand({ command_ref: 'cmd-tx', action: 'social.memory.admit', action_version: 'v1', owner_ref: 'owner-a', actor_ref: 'actor-a', params: {}, idempotency: { key: 'idem-tx', required: true }, confirm_digest: null, source: { kind: 'cli', client_ref: 'test', request_ref: 'req-tx' } });
      await expect(withApplicationTransaction(instance.db, command, async (tx) => {
        await tx.repositories.receipts.reserve({ owner_ref: 'owner-a', scope: 'social.memory.admit', idempotency_key: 'idem-tx', payload_digest: command.payload_digest, result: { schema: 'assistant.canonical_result.v1', command_ref: command.command_ref, action: command.action, status: 'accepted', outcome: 'accepted', resource: null, receipt_ref: null, events: null, error: null, recovery: { kind: 'poll' }, replayed: false, accepted_at: new Date().toISOString() } });
        await tx.repositories.events.append({ owner_ref: 'owner-a', event_type: 'test', aggregate_type: 'memory', aggregate_ref: 'm', revision: 1, data: {} });
        await tx.repositories.outbox.enqueue({ effect_id: 'effect-tx', owner_ref: 'owner-a', effect_kind: 'test', payload: {} });
        await tx.repositories.projections.put('owner-a', 'memory', 1, {});
        throw new Error('handler failure');
      })).rejects.toThrow('handler failure');
      for (const table of ['assistant_command_receipts', 'assistant_events', 'assistant_outbox_effects', 'assistant_projection_versions']) expect(Number((await instance.db.execute(sql.raw(`SELECT count(*)::int AS count FROM ${table} WHERE owner_ref = 'owner-a'`)))[0]?.count)).toBe(0);
    } finally { await instance.close(); }
  });
  test('external I/O is not present in callback ports', async () => {
    const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db);
    try {
      const command = createApplicationCommand({ command_ref: 'cmd-io', action: 'system.capabilities', action_version: 'v1', owner_ref: 'owner-a', actor_ref: 'actor-a', params: {}, idempotency: { required: false }, confirm_digest: null, source: { kind: 'mcp', client_ref: 'test', request_ref: 'req-io' } });
      let observedOutside = false;
      await withApplicationTransaction(instance.db, command, async (tx) => { expect(tx).not.toHaveProperty('external'); });
      await Promise.resolve().then(() => { observedOutside = true; });
      expect(observedOutside).toBe(true);
    } finally { await instance.close(); }
  });
});
