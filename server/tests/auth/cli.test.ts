import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPgliteAssistantDb } from '../../src/db/client.js';
import { AuthStore } from '../../src/auth/store.js';
import { runAuthCli, runAuthCommand } from '../../src/auth/cli.js';
import { executeCliArgs } from '../../src/cli.js';

const dirs: string[] = [];
const saved = { dir: process.env.PA_DATA_DIR, persistence: process.env.PA_PERSISTENCE };
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const [k, v] of Object.entries({ PA_DATA_DIR: saved.dir, PA_PERSISTENCE: saved.persistence })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('status, devices, pairing-code and revoke on an attached store', async () => {
  const store = new AuthStore();
  expect((await runAuthCommand(store, 'status')).facts.bootstrapped).toBe(false);
  await expect(runAuthCommand(store, 'devices')).rejects.toMatchObject({ code: 'not_bootstrapped' });
  const { device } = store.bootstrap('owner', 'desktop');
  const list = await runAuthCommand(store, 'devices');
  expect(list.rows?.map((r) => r.id)).toEqual([device.device_id]);
  const code = await runAuthCommand(store, 'pairing-code');
  expect(String(code.facts.code)).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  expect(store.pair(String(code.facts.code), 'phone')?.owner_ref).toBe('owner');
  await expect(runAuthCommand(store, 'revoke')).rejects.toMatchObject({ code: 'missing_argument' });
  await expect(runAuthCommand(store, 'revoke', 'dev_nope')).rejects.toMatchObject({ code: 'not_found' });
  expect((await runAuthCommand(store, 'revoke', device.device_id)).facts.revoked).toBe(true);
  await expect(runAuthCommand(store, 'nope')).rejects.toMatchObject({ code: 'unknown_subcommand' });
});

test('pa auth reads and writes the server database across runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-auth-cli-'));
  dirs.push(dir);
  const seed = await createPgliteAssistantDb(dir);
  const s = new AuthStore();
  await s.attach(seed.db);
  const { token, device } = s.bootstrap('owner', 'desktop');
  await s.settle();
  await seed.close();

  process.env.PA_DATA_DIR = dir;
  delete process.env.PA_PERSISTENCE;
  const status = await executeCliArgs(['auth', 'status', '--json']);
  expect(status.exitCode).toBe(0);
  expect(status.envelope?.facts).toMatchObject({ bootstrapped: true, owner_ref: 'owner', devices: 1 });
  const code = await runAuthCli('pairing-code');
  const revoked = await executeCliArgs(['auth', 'revoke', device.device_id, '--json']);
  expect(revoked.exitCode).toBe(0);

  // What the server sees on its next start
  const reopened = await createPgliteAssistantDb(dir);
  const server = new AuthStore();
  await server.attach(reopened.db);
  expect(server.authenticate(token)).toBeUndefined();
  expect(server.pair(String(code.facts.code), 'phone')?.owner_ref).toBe('owner');
  await server.settle();
  await reopened.close();
});

test('memory persistence is refused with a pointer to the web app', async () => {
  process.env.PA_PERSISTENCE = 'memory';
  const r = await executeCliArgs(['auth', 'devices', '--json']);
  expect(r.exitCode).toBe(1);
  expect(r.envelope?.error?.code).toBe('auth_store_unavailable');
});
