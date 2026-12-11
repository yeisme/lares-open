import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import { filterPageSlotData } from '../src/plugins/index.js';
import { listPageSlots } from '../src/plugins/routes.js';

const owner = 'yeisme';
const slot = (permissions: string[]) => ({
  page_id: 'feed',
  title: '权限测试',
  icon: 'table-2',
  kind: 'declarative',
  layout: 'list',
  permissions,
  blocks: [{
    type: 'table',
    columns: ['event_ref', 'todo_ref', 'artifact_ref'],
    rows: [{ event_ref: 'event-1', todo_ref: 'todo-1', artifact_ref: 'artifact-1' }],
  }],
});

async function project(pluginPermissions: string[], pagePermissions: string[]) {
  const control = createSeededControlPlane(undefined, owner);
  await control.office.plugins.installPlugin(owner, {
    id: 'permission-page',
    tier: 'declarative',
    permissions: pluginPermissions,
    ui_slots: [slot(pagePermissions)],
  });
  control.office.plugins.enablePlugin(owner, 'permission-page', 1);
  return listPageSlots(control, owner).slots[0]!;
}

describe('page plugin permission filtering', () => {
  test('omits unauthorized event, todo, and artifact fields completely', async () => {
    const projected = await project(['event.read'], ['event.read', 'todo.read', 'artifact.read']);
    const row = (projected.blocks![0]!.rows as Array<Record<string, unknown>>)[0]!;
    expect('event_ref' in row).toBe(true);
    expect('todo_ref' in row).toBe(false);
    expect('artifact_ref' in row).toBe(false);
    expect(projected.permissions).toEqual(['event.read']);
  });

  test('keeps fields whose permissions are granted', async () => {
    const projected = await project(['event.read', 'todo.read', 'artifact.read'], ['event.read', 'todo.read', 'artifact.read']);
    const row = (projected.blocks![0]!.rows as Array<Record<string, unknown>>)[0]!;
    expect('event_ref' in row).toBe(true);
    expect('todo_ref' in row).toBe(true);
    expect('artifact_ref' in row).toBe(true);
  });

  test('throws for a permission outside the vocabulary', () => {
    expect(() => filterPageSlotData({ event_ref: 'event-1' }, ['root.shell'])).toThrow('invalid_argument');
  });

  test('fails closed for every plugin write route while the device is locked', async () => {
    const owner = 'plugin-lock-owner';
    const control = createSeededControlPlane(undefined, owner);
    const handler = createHttpHandler(control);
    const headers = { 'x-user-ref': owner, 'content-type': 'application/json' };
    const manifest = {
      id: 'locked-plugin',
      name: 'Locked plugin',
      tier: 'declarative',
      permissions: ['event.read'],
      ui_slots: [slot(['event.read'])],
    };
    const request = (path: string, init: RequestInit = {}) => handler(new Request(`http://127.0.0.1${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
    }));

    expect((await request('/v1/plugins', { method: 'POST', body: JSON.stringify(manifest) }))?.status).toBe(201);
    expect((await request('/v1/plugins/locked-plugin/enable', { method: 'POST', body: JSON.stringify({ expected_revision: 1 }) }))?.status).toBe(200);
    const before = control.office.plugins.get(owner, 'locked-plugin');
    control.store.deviceLocked.set(owner, true);

    const lockedCalls: Array<Promise<Response | undefined>> = [
      request('/v1/plugins', { method: 'POST', body: JSON.stringify({ ...manifest, id: 'blocked-install' }) }),
      request('/v1/plugins/locked-plugin/install', { method: 'POST', body: JSON.stringify(manifest) }),
      ...(['enable', 'disable', 'kill', 'rollback'] as const).map((action) => request(`/v1/plugins/locked-plugin/${action}`, { method: 'POST', body: JSON.stringify({ expected_revision: before.revision }) })),
      request('/v1/plugins/locked-plugin', { method: 'DELETE', body: JSON.stringify({ expected_revision: before.revision }) }),
      request('/v1/office/plugins/locked-plugin', { method: 'PATCH', body: JSON.stringify({ enabled: false }) }),
    ];
    for (const response of await Promise.all(lockedCalls)) {
      expect(response?.status).toBe(423);
      const body = (await response!.json()) as { error: { code: string; recovery: string } };
      expect(body.error.code).toBe('device_locked');
      expect(body.error.recovery).toBe('unlock_device');
    }
    expect(control.office.plugins.get(owner, 'locked-plugin')).toMatchObject({ state: before.state, revision: before.revision });
    expect(() => control.office.plugins.get(owner, 'blocked-install')).toThrow('plugin_not_found');

    control.store.deviceLocked.set(owner, false);
    const unlocked = await request('/v1/plugins/locked-plugin/disable', { method: 'POST', body: JSON.stringify({ expected_revision: before.revision }) });
    expect(unlocked?.status).toBe(200);
    expect(control.office.plugins.get(owner, 'locked-plugin').state).toBe('disabled');
    const officeUnlocked = await request('/v1/office/plugins/locked-plugin', { method: 'PATCH', body: JSON.stringify({ enabled: true }) });
    expect(officeUnlocked?.status).toBe(200);
    expect(control.office.plugins.get(owner, 'locked-plugin').state).toBe('enabled');
  });
});
