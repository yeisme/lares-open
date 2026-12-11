import { createAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { seedWorkbenchStore } from '../src/core.js';

const owner = process.env.PA_OWNER_REF ?? 'yeisme';
const { client, db } = createAssistantDb();
try {
  const store = await PostgresStore.open(db, owner);
  if (store.goals.size > 0 || store.bots.size > 0) {
    throw new Error('Refusing to bootstrap a non-empty assistant database.');
  }
  seedWorkbenchStore(store, owner);
  await store.flushPersistence();
  console.log(`assistant demo state bootstrapped for owner ${owner}`);
} finally {
  await client.end();
}
