import { createAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';

const { client, db } = createAssistantDb();
try { await migrateAssistantDb(db); console.log('assistant database migrated'); }
finally { await client.end(); }
