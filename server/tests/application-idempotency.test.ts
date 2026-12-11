import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { ApplicationDispatcher } from '../src/application/dispatcher.js';

const identity = { owner_ref: 'w3-owner', actor_ref: 'w3-owner', source_kind: 'cli' as const, client_ref: 'w3', request_ref: 'w3-request' };
async function fixture() { const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db); return instance; }

describe('application durable idempotency', () => {
  test('same digest replay emits no event, outbox row, or second handler effect', async () => {
    const db = await fixture(); let calls = 0;
    try {
      const dispatcher = new ApplicationDispatcher({ db: db.db, handlers: { 'social.memory.admit': async ({ tx }) => { calls++; return { status: 'accepted', outcome: 'accepted', resource: { kind: 'memory', ref: 'w3-memory', revision: 1 }, event: { event_type: 'w3.admitted', aggregate_type: 'memory', aggregate_ref: 'w3-memory', revision: 1 }, outbox: { effect_id: 'w3-effect', effect_kind: 'w3.effect' } }; } } });
      const params = { space_ref: 'w3-space', topic: 'w3-topic', text: 'safe' };
      const first = await dispatcher.dispatch({ action: 'social.memory.admit', params, identity, idempotency_key: 'w3-key' });
      const replay = await dispatcher.dispatch({ action: 'social.memory.admit', params, identity, idempotency_key: 'w3-key' });
      expect(replay.replayed).toBe(true); expect(calls).toBe(1);
      expect(Number((await db.db.execute(sql`SELECT count(*)::int AS count FROM assistant_events WHERE owner_ref = 'w3-owner'`))[0]?.count)).toBe(1);
      expect(Number((await db.db.execute(sql`SELECT count(*)::int AS count FROM assistant_outbox_effects WHERE owner_ref = 'w3-owner'`))[0]?.count)).toBe(1);
    } finally { await db.close(); }
  });

  test('different digest conflicts and cannot invoke effect', async () => {
    const db = await fixture(); let calls = 0;
    try {
      const dispatcher = new ApplicationDispatcher({ db: db.db, handlers: { 'social.memory.admit': async () => { calls++; return { status: 'accepted', outcome: 'accepted' }; } } });
      await dispatcher.dispatch({ action: 'social.memory.admit', params: { space_ref: 'w3', topic: 'same', text: 'one' }, identity, idempotency_key: 'w3-conflict' });
      const result = await dispatcher.dispatch({ action: 'social.memory.admit', params: { space_ref: 'w3', topic: 'same', text: 'two' }, identity, idempotency_key: 'w3-conflict' });
      expect(result.error?.code).toBe('idempotency_conflict'); expect(result.status).toBe('failed'); expect(calls).toBe(1);
    } finally { await db.close(); }
  });
});
