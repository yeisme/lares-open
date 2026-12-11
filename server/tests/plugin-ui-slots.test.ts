import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { PostgresStore } from '../src/persistence.js';
const owner = 'yeisme';
describe('plugin UI slots', () => {
  test('GET /v1/plugin-ui-slots returns enabled slots only', async () => { const c = new ControlPlane(undefined, new FakeHermesAdapter()); await c.office.plugins.installPlugin(owner, { id: 'ui-enabled', name: 'Enabled', tier: 'ui_sandbox', ui_slots: [{ slot: 'right' }] }); c.office.plugins.enablePlugin(owner, 'ui-enabled', 1); await c.office.plugins.installPlugin(owner, { id: 'ui-disabled', name: 'Disabled', tier: 'ui_sandbox', ui_slots: [{ slot: 'hidden' }] }); const s = createServer(c, 0); try { const r = await fetch('http://127.0.0.1:' + s.port + '/v1/plugin-ui-slots', { headers: { 'x-user-ref': owner } }); expect(r.status).toBe(200); expect(await r.json()).toEqual({ slots: [{ plugin_id: 'ui-enabled', plugin_name: 'Enabled', tier: 'ui_sandbox', slot: { slot: 'right' } }] }); } finally { s.stop(true); } });
  test('plugin list, revision, and UI slots survive restart', async () => { const dir = mkdtempSync(join(tmpdir(), 'pa-plugin-ui-slots-')); try { const db1 = await createPgliteAssistantDb(join(dir, 'pgdata')); const store1 = await PostgresStore.open(db1.db, owner); const c1 = new ControlPlane(store1, new FakeHermesAdapter(), undefined, store1.runtimeRepository); await attachOfficeDb(c1.office, db1.db, owner); await c1.office.plugins.installPlugin(owner, { id: 'restart-plugin', name: 'Restart', tier: 'ui_sandbox', ui_slots: [{ slot: 'inspector' }] }); c1.office.plugins.enablePlugin(owner, 'restart-plugin', 1); await c1.office.persistence.settle(); await store1.flushPersistence(); await db1.close(); const db2 = await createPgliteAssistantDb(join(dir, 'pgdata')); const store2 = await PostgresStore.open(db2.db, owner); const c2 = new ControlPlane(store2, new FakeHermesAdapter(), undefined, store2.runtimeRepository); await attachOfficeDb(c2.office, db2.db, owner); expect(c2.office.plugins.get(owner, 'restart-plugin')).toMatchObject({ state: 'enabled', revision: 2, name: 'Restart', ui_slots: [{ slot: 'inspector' }] }); await db2.close(); } finally { rmSync(dir, { recursive: true, force: true }); } });
});
