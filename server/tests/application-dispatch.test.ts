import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { ApplicationDispatcher } from '../src/application/dispatcher.js';

const identity = { owner_ref: 'owner-a', actor_ref: 'actor-a', source_kind: 'cli' as const, client_ref: 'test', request_ref: 'request-1' };
async function dbFixture() { const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db); return instance; }

describe('application dispatcher', () => {
  test('same key/digest replays without second handler, event, or outbox', async () => {
    const instance = await dbFixture(); let calls = 0;
    try {
      const dispatcher = new ApplicationDispatcher({ db: instance.db, handlers: { 'social.memory.admit': async ({ tx }) => { calls++; return { status: 'accepted', outcome: 'accepted', resource: { kind: 'memory', ref: 'memory-1', revision: 1 }, event: { event_type: 'memory.admitted', aggregate_type: 'memory', aggregate_ref: 'memory-1', revision: 1 }, outbox: { effect_id: 'effect-1', effect_kind: 'memory.index' }, projection: { name: 'memory', version: 1, state: {} } }; } } });
      const params = { space_ref: 'space-1', topic: 'topic', text: 'safe' };
      const first = await dispatcher.dispatch({ action: 'social.memory.admit', params, identity, idempotency_key: 'idem-1' });
      const replay = await dispatcher.dispatch({ action: 'social.memory.admit', params, identity, idempotency_key: 'idem-1' });
      expect(first.status).toBe('accepted'); expect(replay.replayed).toBe(true); expect(calls).toBe(1);
      expect(Number((await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_events WHERE owner_ref = 'owner-a'`))[0]?.count)).toBe(1);
      expect(Number((await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_outbox_effects WHERE owner_ref = 'owner-a'`))[0]?.count)).toBe(1);
    } finally { await instance.close(); }
  });
  test('different digest returns idempotency conflict without invocation', async () => {
    const instance = await dbFixture(); let calls = 0;
    try {
      const dispatcher = new ApplicationDispatcher({ db: instance.db, handlers: { 'social.memory.admit': async () => { calls++; return { status: 'accepted', outcome: 'accepted' }; } } });
      await dispatcher.dispatch({ action: 'social.memory.admit', params: { space_ref: 's', topic: 't', text: 'one' }, identity, idempotency_key: 'idem-2' });
      const conflict = await dispatcher.dispatch({ action: 'social.memory.admit', params: { space_ref: 's', topic: 't', text: 'two' }, identity, idempotency_key: 'idem-2' });
      expect(conflict.error?.code).toBe('idempotency_conflict'); expect(calls).toBe(1);
    } finally { await instance.close(); }
  });
});
