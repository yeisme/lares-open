import { afterEach, describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer } from '../src/core.js';

const ownerA = 'plugin-owner-a';
const ownerB = 'plugin-owner-b';
const manifest = {
  id: 'uninstallable-page',
  name: 'Uninstallable page',
  tier: 'declarative' as const,
  permissions: ['event.read'],
  ui_slots: [{
    page_id: 'lab', title: 'Lab', icon: 'flask-conical', kind: 'declarative', layout: 'custom',
    permissions: ['event.read'], blocks: [{ type: 'table', columns: [], rows: [] }],
  }],
};

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

async function start() {
  const control = createSeededControlPlane(undefined, ownerA);
  await control.office.plugins.installPlugin(ownerA, manifest);
  control.office.plugins.enablePlugin(ownerA, manifest.id, 1);
  const server = createServer(control, 0);
  servers.push(server);
  return { control, base: `http://127.0.0.1:${server.port}` };
}

function call(base: string, path: string, owner: string, init: RequestInit = {}) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-user-ref': owner, ...(init.headers ?? {}) },
  });
}

describe('plugin management uninstall', () => {
  test('DELETE uninstalls a plugin and removes its page-slots projection', async () => {
    const { base } = await start();
    const before = await call(base, '/v1/page-slots', ownerA);
    expect(before.status).toBe(200);
    expect((await before.json() as { slots: Array<{ plugin_id: string }> }).slots.map((slot) => slot.plugin_id)).toContain(manifest.id);

    const deleted = await call(base, `/v1/plugins/${manifest.id}`, ownerA, { method: 'DELETE', headers: { 'idempotency-key': 'uninstall-once' } });
    expect(deleted.status).toBe(200);
    expect((await deleted.json() as { plugin: { state: string } }).plugin.state).toBe('rolled_back');

    const replay = await call(base, "/v1/plugins/" + manifest.id, ownerA, { method: 'DELETE', headers: { 'idempotency-key': 'uninstall-once' } });
    expect(replay.status).toBe(200);
    expect((await replay.json() as { id: string; revision: number; uninstalled: boolean }).uninstalled).toBe(true);

    const after = await call(base, '/v1/page-slots', ownerA);
    expect(after.status).toBe(200);
    expect((await after.json() as { slots: Array<{ plugin_id: string }> }).slots.some((slot) => slot.plugin_id === manifest.id)).toBe(false);
  });

  test('DELETE returns 404 for a missing plugin', async () => {
    const { base } = await start();
    const response = await call(base, '/v1/plugins/missing-plugin', ownerA, { method: 'DELETE' });
    expect(response.status).toBe(404);
    expect((await response.json() as { error: { code: string } }).error.code).toBe('not_found');
  });

  test('DELETE is owner-scoped and cannot remove another owner plugin', async () => {
    const { base } = await start();
    const response = await call(base, `/v1/plugins/${manifest.id}`, ownerB, { method: 'DELETE' });
    expect(response.status).toBe(404);
    const stillThere = await call(base, `/v1/plugins/${manifest.id}`, ownerA);
    expect(stillThere.status).toBe(200);
    expect((await stillThere.json() as { plugin: { state: string } }).plugin.state).toBe('enabled');
  });
});
