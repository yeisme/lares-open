import {describe, expect, test} from 'bun:test';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createPgliteAssistantDb} from '../src/db/client.js';
import {PostgresStore} from '../src/persistence.js';

describe('persistence coalescing', () => {
  test('coalesces queued snapshot writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-asset-coalesce-'));
    const db = await createPgliteAssistantDb(join(dir, 'pgdata'));
    const store = await PostgresStore.open(db.db, 'coalesce-owner');
    let writes = 0;
    const original = store.persist.bind(store);
    store.persist = async () => { writes += 1; await original(); };
    for (let i = 0; i < 500; i += 1) store.emit('artifact.batch_updated', `abt_${i}`, {owner_ref: 'coalesce-owner'}, {applied: 1});
    await store.flushPersistence();
    expect(writes).toBeLessThanOrEqual(2);
    await db.close();
  });
});
