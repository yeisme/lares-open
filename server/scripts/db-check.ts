import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../src/db/client.js';
import { createAssistantDb, createPgliteAssistantDb } from '../src/db/client.js';
import { ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION, migrateAssistantDb } from '../src/db/migrate.js';

// Without DATABASE_URL, check the migrations against an in-memory PGlite (never touches the dev data dir).
async function check(db: AssistantDb): Promise<void> {
  await db.execute(sql`select 1`);
  await migrateAssistantDb(db);
  const rows = (await db.execute(sql`SELECT version FROM assistant_schema_migrations WHERE version = ${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION}`)) as unknown as Array<{ version: string }>;
  if (!rows[0]) throw new Error(`missing migration ${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION}`);
  // The (owner_ref, dedupe_key) unique constraint must reject a second row for the same key.
  const probe = `dbcheck_${Date.now()}`;
  await db.execute(sql`INSERT INTO assistant_run_events (owner_ref, dedupe_key, event_ref, run_ref, kind, seq, source) VALUES (${probe}, 'k', 'evt_0', 'run_0', 'turn.started', 1, 'native')`);
  let unique = false;
  try {
    await db.execute(sql`INSERT INTO assistant_run_events (owner_ref, dedupe_key, event_ref, run_ref, kind, seq, source) VALUES (${probe}, 'k', 'evt_1', 'run_0', 'turn.started', 2, 'native')`);
  } catch {
    unique = true;
  } finally {
    await db.execute(sql`DELETE FROM assistant_run_events WHERE owner_ref = ${probe}`);
  }
  if (!unique) throw new Error('assistant_run_events (owner_ref, dedupe_key) is not unique');
}

try {
  if (process.env.DATABASE_URL) {
    const { client, db } = createAssistantDb();
    try {
      await check(db);
    } finally {
      await client.end();
    }
  } else {
    const { db, close } = await createPgliteAssistantDb('memory://');
    try {
      await check(db);
    } finally {
      await close();
    }
  }
  console.log(`assistant database ready (${ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION} unique (owner_ref, dedupe_key) ok)`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'assistant database check failed');
  process.exitCode = 1;
}
