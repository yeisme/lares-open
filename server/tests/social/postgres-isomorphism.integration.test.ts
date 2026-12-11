import { expect, test } from 'bun:test';
import { createAssistantDb, createPgliteAssistantDb } from '../../src/db/client.js';
import { SocialRepository } from '../../src/social/repository.js';

/**
 * Social WorkOS 1.2: PGlite / PostgreSQL isomorphism.
 *
 * The existing social suites only ever ran on PGlite, so "migrates and
 * round-trips" was never proven on PostgreSQL. This runs the SAME assertions on
 * both engines. The PostgreSQL leg is gated on an explicit disposable test
 * database (`PA_TEST_DATABASE_URL`) and skips honestly when one is not
 * available - it must never fabricate dual-mode coverage.
 */

const databaseUrl = process.env.PA_TEST_DATABASE_URL;
const pgTest = databaseUrl ? test : test.skip;

const TABLES = [
  'org_spaces', 'bot_genomes', 'group_threads', 'group_orchestration_state', 'market_installs',
  'canvas_docs', 'canvas_hunks', 'missions', 'approval_leases', 'rhythm_briefs', 'taste_rules', 'serendipity_ledger',
] as const;

/** The round-trip contract, independent of engine. */
async function assertSocialRoundTrip(db: Parameters<SocialRepository['attach']>[0]) {
  const a = new SocialRepository();
  await a.attach(db);
  // attach twice: migration must be idempotent
  await a.attach(db);

  a.put('space', { ref: 'space_iso', owner_ref: 'alice', revision: 2, name: 'Co', nested: { k: [1, 2] } });
  a.put('taste', { ref: 'rule_iso', owner_ref: 'alice', space_ref: 'space_iso', revision: 1, text: 't' });
  await a.settle();

  const b = new SocialRepository();
  await b.attach(db);
  expect(b.get('space', 'space_iso', 'alice')).toMatchObject({ name: 'Co', revision: 2, nested: { k: [1, 2] } });
  expect(b.get('taste', 'rule_iso', 'alice')?.space_ref).toBe('space_iso');
  // owner isolation survives the round-trip
  expect(b.get('space', 'space_iso', 'mallory')).toBeUndefined();
  // nothing sensitive is echoed back
  expect(JSON.stringify(b.get('space', 'space_iso', 'alice'))).not.toMatch(/home\/|C:\\\\|sk-live/);
}

test('social migration is idempotent and round-trips on PGlite', async () => {
  const { db, close } = await createPgliteAssistantDb('memory://');
  try { await assertSocialRoundTrip(db); } finally { await close(); }
});

pgTest('social migration is idempotent and round-trips on PostgreSQL with the same contract', async () => {
  const { client, db } = createAssistantDb(databaseUrl);
  try {
    await assertSocialRoundTrip(db);
    // The same canonical table set must exist on PostgreSQL, not a subset.
    for (const table of TABLES) {
      const rows = await db.execute(`SELECT to_regclass('public.${table}') AS present`);
      const present = (rows as unknown as Array<{ present: string | null }>)[0]?.present;
      expect(present).toBe(table);
    }
  } finally { await client.end({ timeout: 1 }); }
});
