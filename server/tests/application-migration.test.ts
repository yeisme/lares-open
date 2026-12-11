import { describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb, ASSISTANT_APPLICATION_COMPATIBILITY_VERSION, ASSISTANT_APPLICATION_COMPATIBILITY_CHECKSUM } from '../src/db/migrate.js';
import { backfillLegacySnapshot } from '../src/application/compatibility.js';
import type { CanonicalResult } from '../src/application/contracts.js';

const result: CanonicalResult = {
  schema: 'assistant.canonical_result.v1', command_ref: 'cmd-legacy', action: 'run.start', status: 'accepted', outcome: 'accepted',
  resource: { kind: 'run', ref: 'run-legacy', revision: 4 }, receipt_ref: null, events: null, error: null,
  recovery: { kind: 'poll' }, replayed: false, accepted_at: '2026-11-19T00:00:00.000Z',
};

describe('application compatibility M5 migration', () => {
  test('checksum is additive and legacy backfill is restart-safe/idempotent', async () => {
    const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db);
    try {
      const ledger = await instance.db.execute(sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_APPLICATION_COMPATIBILITY_VERSION}`) as unknown as Array<{ checksum: string }>;
      expect(ledger[0]?.checksum).toBe(ASSISTANT_APPLICATION_COMPATIBILITY_CHECKSUM);
      const snapshot = { owner_ref: 'owner-a', source_ref: 'legacy-1', payload_digest: 'sha256:legacy-1', revision: 4, result };
      expect((await backfillLegacySnapshot(instance.db, snapshot)).state).toBe('backfilled');
      expect((await backfillLegacySnapshot(instance.db, snapshot)).state).toBe('already_present');
      expect(Number((await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_command_receipts WHERE owner_ref = 'owner-a'`))[0]?.count)).toBe(1);
    } finally { await instance.close(); }
  });

  test('digest/revision conflict stops and records one auditable conflict without overwriting', async () => {
    const instance = await createPgliteAssistantDb('memory://'); await migrateAssistantDb(instance.db);
    try {
      const original = { owner_ref: 'owner-a', source_ref: 'legacy-2', payload_digest: 'sha256:original', revision: 3, result: { ...result, resource: { ...result.resource!, revision: 3 } } };
      await backfillLegacySnapshot(instance.db, original);
      const conflict = { ...original, payload_digest: 'sha256:different', revision: 4, result: { ...result, resource: { ...result.resource!, revision: 4 } } };
      expect((await backfillLegacySnapshot(instance.db, conflict)).state).toBe('conflict');
      expect((await backfillLegacySnapshot(instance.db, conflict)).state).toBe('conflict');
      expect(Number((await instance.db.execute(sql`SELECT count(*)::int AS count FROM assistant_audit_entries WHERE event_type = 'application.migration_conflict'`))[0]?.count)).toBe(1);
      const preserved = await instance.db.execute(sql`SELECT payload_digest FROM assistant_command_receipts WHERE owner_ref = 'owner-a' AND idempotency_key = 'legacy-2'`) as unknown as Array<{ payload_digest: string }>;
      expect(preserved[0]?.payload_digest).toBe('sha256:original');
    } finally { await instance.close(); }
  });
});
