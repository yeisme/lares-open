import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { assistantPlugins } from '../src/db/schema.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { PostgresStore } from '../src/persistence.js';
import { sha256 } from '../src/plugins/index.js';

const ownerA = 'plugin-restart-owner-a';
const ownerB = 'plugin-restart-owner-b';

const servers: Array<ReturnType<typeof createServer>> = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempPgDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return join(dir, 'pgdata');
}

async function openInstance(pgDir: string, owner?: string) {
  const opened = await createPgliteAssistantDb(pgDir);
  const store = await PostgresStore.open(opened.db, owner ?? ownerA);
  const control = new ControlPlane(store, new FakeHermesAdapter(), undefined, store.runtimeRepository);
  await attachOfficeDb(control.office, opened.db, owner);
  const server = createServer(control, 0);
  servers.push(server);
  return {
    ...opened,
    store,
    control,
    server,
    base: `http://127.0.0.1:${server.port}`,
  };
}

function call(base: string, path: string, owner: string, init: RequestInit = {}) {
  return fetch(`${base}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-user-ref': owner,
      ...(init.headers ?? {}),
    },
  });
}

async function buildPagePluginPayload(id: string, contentText: string) {
  const digest = await sha256(contentText);
  return {
    digest,
    manifest: {
      id,
      name: 'Restart Persistent Page',
      version: '1.0.0',
      tier: 'declarative' as const,
      digest_sha256: digest,
      content: contentText,
      permissions: ['event.read'],
      ui_slots: [
        {
          page_id: 'ops-board',
          slot_ref: `page:${id}:ops-board`,
          title: 'Ops Board',
          icon: 'layout-dashboard',
          kind: 'declarative',
          layout: 'list',
          permissions: ['event.read', 'todo.read'],
          blocks: [
            {
              type: 'table',
              columns: ['event_ref', 'todo_ref'],
              rows: [{ event_ref: 'evt_1', todo_ref: 'todo_secret' }],
            },
          ],
        },
      ],
    },
  };
}

describe('plugin restart persistence & fail-closed recovery (PGlite integration)', () => {
  test('persists storage_json metadata/digest across PGlite restart and isolates owners on /v1/page-slots', async () => {
    const pgDir = makeTempPgDir('lares-plugin-restart-');
    const contentText = JSON.stringify({ page: 'ops-board', version: 1 });
    const { digest, manifest } = await buildPagePluginPayload('ops-page-plugin', contentText);

    // Session 1: install -> enable -> settle -> verify DB storage_json -> shutdown
    const inst1 = await openInstance(pgDir);
    try {
      const installRes = await call(inst1.base, '/v1/plugins', ownerA, {
        method: 'POST',
        body: JSON.stringify(manifest),
      });
      expect(installRes.status).toBe(201);
      const installBody = (await installRes.json()) as {
        digest_verified: boolean;
        plugin: {
          id: string;
          state: string;
          revision: number;
          digest_sha256: string;
          storage: {
            storage_ref: string;
            content_digest_sha256: string;
            content_bytes: number;
            content_encoding: string;
            content_verified: boolean;
            slot_refs: string[];
          };
        };
      };
      expect(installBody.digest_verified).toBe(true);
      expect(installBody.plugin.state).toBe('installed');
      expect(installBody.plugin.revision).toBe(1);
      expect(installBody.plugin.digest_sha256).toBe(digest);
      expect(installBody.plugin.storage.content_digest_sha256).toBe(digest);
      expect(installBody.plugin.storage.content_bytes).toBe(new TextEncoder().encode(contentText).byteLength);
      expect(installBody.plugin.storage.content_encoding).toBe('utf-8');
      expect(installBody.plugin.storage.content_verified).toBe(true);
      expect(installBody.plugin.storage.slot_refs).toEqual(['page:ops-page-plugin:ops-board']);
      expect(installBody.plugin.storage.storage_ref).toContain(`plg_blob:${ownerA}:ops-page-plugin:`);

      const enableRes = await call(inst1.base, '/v1/plugins/ops-page-plugin/enable', ownerA, {
        method: 'POST',
        body: JSON.stringify({ expected_revision: 1 }),
      });
      expect(enableRes.status).toBe(200);
      const enableBody = (await enableRes.json()) as { plugin: { state: string; revision: number } };
      expect(enableBody.plugin.state).toBe('enabled');
      expect(enableBody.plugin.revision).toBe(2);

      // Verify assistant_plugins.storage_json was written in PGlite
      const rows = await inst1.db
        .select()
        .from(assistantPlugins)
        .where(eq(assistantPlugins.pluginRef, `plg:${ownerA}:ops-page-plugin`));
      expect(rows).toHaveLength(1);
      const storedRow = rows[0]!;
      expect(storedRow.state).toBe('enabled');
      expect(storedRow.revision).toBe(2);
      expect(storedRow.digestSha256).toBe(digest);
      const storageJson = storedRow.storageJson as Record<string, unknown>;
      expect(storageJson.content_digest_sha256).toBe(digest);
      expect(storageJson.content_verified).toBe(true);
      expect(storageJson.slot_refs).toEqual(['page:ops-page-plugin:ops-board']);
      expect(typeof storageJson.storage_ref).toBe('string');

      await inst1.control.office.persistence.settle();
      await inst1.store.flushPersistence();
      inst1.server.stop(true);
      await inst1.close();
    } finally {
      // already closed above on success
    }

    // Session 2: cold restart / re-attach against the same PGlite directory
    const inst2 = await openInstance(pgDir);
    try {
      // Same owner: GET /v1/page-slots returns enabled slot with monotonic revision & digest
      const slotsRes = await call(inst2.base, '/v1/page-slots', ownerA);
      expect(slotsRes.status).toBe(200);
      const slotsBody = (await slotsRes.json()) as {
        schema: string;
        revision: number;
        slots: Array<{
          slot_ref: string;
          plugin_id: string;
          page_id: string;
          state: string;
          digest_sha256: string | null;
          permissions: string[];
          blocks?: Array<{ rows?: Array<Record<string, unknown>> }>;
        }>;
      };
      expect(slotsBody.schema).toBe('lares.page_slots.v1');
      expect(slotsBody.revision).toBe(2);
      expect(slotsBody.slots).toHaveLength(1);
      expect(slotsBody.slots[0]).toMatchObject({
        slot_ref: 'page:ops-page-plugin:ops-board',
        plugin_id: 'ops-page-plugin',
        page_id: 'ops-board',
        state: 'enabled',
        digest_sha256: digest,
        permissions: ['event.read'],
      });
      const row = slotsBody.slots[0]?.blocks?.[0]?.rows?.[0];
      expect(row && 'event_ref' in row).toBe(true);
      expect(row && 'todo_ref' in row).toBe(false);

      // Same owner: GET /v1/plugins/:id preserves storage metadata & digest without leaking content
      const getRes = await call(inst2.base, '/v1/plugins/ops-page-plugin', ownerA);
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        plugin: {
          revision: number;
          digest_sha256: string;
          storage: { content_digest_sha256: string; slot_refs: string[]; storage_ref: string };
          content?: unknown;
        };
      };
      expect(getBody.plugin.revision).toBe(2);
      expect(getBody.plugin.digest_sha256).toBe(digest);
      expect(getBody.plugin.storage.content_digest_sha256).toBe(digest);
      expect(getBody.plugin.storage.slot_refs).toEqual(['page:ops-page-plugin:ops-board']);
      expect(getBody.plugin.content).toBeUndefined();

      // Monotonic revision increment after restart (disable -> enable)
      const disRes = await call(inst2.base, '/v1/plugins/ops-page-plugin/disable', ownerA, {
        method: 'POST',
        body: JSON.stringify({ expected_revision: 2 }),
      });
      expect(disRes.status).toBe(200);
      const reEnableRes = await call(inst2.base, '/v1/plugins/ops-page-plugin/enable', ownerA, {
        method: 'POST',
        body: JSON.stringify({ expected_revision: 3 }),
      });
      expect(reEnableRes.status).toBe(200);
      const slotsAfter = (await (await call(inst2.base, '/v1/page-slots', ownerA)).json()) as {
        revision: number;
        slots: Array<{ digest_sha256: string | null }>;
      };
      expect(slotsAfter.revision).toBe(4);
      expect(slotsAfter.slots[0]?.digest_sha256).toBe(digest);

      // Cross-owner isolation: 404 on plugin get/delete and empty slots on /v1/page-slots
      const bobGet = await call(inst2.base, '/v1/plugins/ops-page-plugin', ownerB);
      expect(bobGet.status).toBe(404);
      const bobList = (await (await call(inst2.base, '/v1/plugins', ownerB)).json()) as { plugins: unknown[] };
      expect(bobList.plugins).toEqual([]);
      const bobSlots = await call(inst2.base, '/v1/page-slots', ownerB);
      expect(bobSlots.status).toBe(200);
      expect((await bobSlots.json()) as { slots: unknown[] }).toMatchObject({ slots: [] });
      const bobDelete = await call(inst2.base, '/v1/plugins/ops-page-plugin', ownerB, { method: 'DELETE' });
      expect(bobDelete.status).toBe(404);
    } finally {
      inst2.server.stop(true);
      await inst2.close();
    }
  });

  test('fails closed on DB write failure without false success or in-memory state corruption', async () => {
    const pgDir = makeTempPgDir('lares-plugin-failclosed-');
    const opened = await createPgliteAssistantDb(pgDir);
    let failPluginWrites = false;

    // Wrap db.insert to inject a simulated persistence failure for assistantPlugins
    const dbWithFault = new Proxy(opened.db, {
      get(target, prop, receiver) {
        if (prop === 'insert') {
          return (table: unknown, ...rest: unknown[]) => {
            if (failPluginWrites && table === assistantPlugins) {
              return {
                values: () => ({
                  onConflictDoUpdate: () => Promise.reject(new Error('simulated_db_write_failure')),
                }),
              };
            }
            return (target.insert as (...args: unknown[]) => unknown)(table, ...rest);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as typeof opened.db;

    const store = await PostgresStore.open(opened.db, ownerA);
    const control = new ControlPlane(store, new FakeHermesAdapter(), undefined, store.runtimeRepository);
    await attachOfficeDb(control.office, dbWithFault);
    const server = createServer(control, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;

    try {
      const { manifest: m1 } = await buildPagePluginPayload('stable-page', '{"v":1}');
      const { manifest: m2 } = await buildPagePluginPayload('transient-page', '{"v":2}');

      // Baseline: install and enable stable-page while DB is healthy
      expect((await call(base, '/v1/plugins', ownerA, { method: 'POST', body: JSON.stringify(m1) })).status).toBe(201);
      expect((await call(base, '/v1/plugins/stable-page/enable', ownerA, { method: 'POST', body: JSON.stringify({ expected_revision: 1 }) })).status).toBe(200);
      expect(control.office.plugins.get(ownerA, 'stable-page')).toMatchObject({ state: 'enabled', revision: 2 });

      // Inject DB write failure
      failPluginWrites = true;

      // 1) HTTP install fails with 503 and does NOT leave transient-page in memory
      const failedInstall = await call(base, '/v1/plugins', ownerA, { method: 'POST', body: JSON.stringify(m2) });
      expect(failedInstall.status).toBe(503);
      expect((await failedInstall.json()) as { error: { code: string } }).toMatchObject({
        error: { code: 'persistence_failed' },
      });
      expect(() => control.office.plugins.get(ownerA, 'transient-page')).toThrow('plugin_not_found');

      // 2) HTTP disable / kill / rollback fail with 503 and preserve prior in-memory state & revision
      for (const action of ['disable', 'kill', 'rollback'] as const) {
        const res = await call(base, `/v1/plugins/stable-page/${action}`, ownerA, {
          method: 'POST',
          body: JSON.stringify({ expected_revision: 2 }),
        });
        expect(res.status).toBe(503);
        const current = control.office.plugins.get(ownerA, 'stable-page');
        expect(current.state).toBe('enabled');
        expect(current.revision).toBe(2);
      }

      // 3) Direct PluginHost.faultPlugin + persistence.settle() also rolls back in-memory state
      control.office.plugins.faultPlugin(ownerA, 'stable-page', 'injected fault');
      await expect(control.office.persistence.settle()).rejects.toThrow('simulated_db_write_failure');
      const afterFaultRollback = control.office.plugins.get(ownerA, 'stable-page');
      expect(afterFaultRollback.state).toBe('enabled');
      expect(afterFaultRollback.revision).toBe(2);
      expect(afterFaultRollback.fault_detail).toBeUndefined();

      // 4) /v1/page-slots still reflects the intact committed plugin
      const slotsRes = await call(base, '/v1/page-slots', ownerA);
      expect(slotsRes.status).toBe(200);
      const slotsBody = (await slotsRes.json()) as { revision: number; slots: Array<{ plugin_id: string }> };
      expect(slotsBody.revision).toBe(2);
      expect(slotsBody.slots.map((s) => s.plugin_id)).toEqual(['stable-page']);
    } finally {
      server.stop(true);
      await opened.close();
    }
  });

  test('fails closed during restart hydration if stored digest_sha256 and storage_json diverge', async () => {
    const pgDir = makeTempPgDir('lares-plugin-integrity-');
    const { manifest } = await buildPagePluginPayload('tampered-page', '{"integrity":true}');

    const inst1 = await openInstance(pgDir);
    try {
      expect((await call(inst1.base, '/v1/plugins', ownerA, { method: 'POST', body: JSON.stringify(manifest) })).status).toBe(201);
      // Tamper storage_json.content_digest_sha256 directly in DB
      await inst1.db
        .update(assistantPlugins)
        .set({ storageJson: { content_digest_sha256: '0'.repeat(64), slot_refs: ['page:tampered-page:ops-board'] } })
        .where(eq(assistantPlugins.pluginRef, `plg:${ownerA}:tampered-page`));
      inst1.server.stop(true);
      await inst1.close();
    } finally {
      // closed above
    }

    const opened2 = await createPgliteAssistantDb(pgDir);
    try {
      const store2 = await PostgresStore.open(opened2.db, ownerA);
      const cp2 = new ControlPlane(store2, new FakeHermesAdapter(), undefined, store2.runtimeRepository);
      await expect(attachOfficeDb(cp2.office, opened2.db, ownerA)).rejects.toThrow('plugin_digest_mismatch');
    } finally {
      await opened2.close();
    }
  });
});
