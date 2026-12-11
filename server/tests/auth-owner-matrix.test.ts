import { afterEach, describe, expect, test } from 'bun:test';
import { authStore } from '../src/auth/store.js';
import { createSeededControlPlane } from '../src/core.js';
import { createServer } from '../src/http/server.js';

const savedEnv = {
  authMode: process.env.PA_AUTH_MODE,
  nodeEnv: process.env.NODE_ENV,
  trustProxy: process.env.PA_TRUST_PROXY_AUTH,
  ownerRef: process.env.PA_OWNER_REF,
};
const servers: Array<ReturnType<typeof createServer>> = [];

const pluginManifest = {
  id: 'owner-matrix-page',
  name: 'Owner matrix page',
  version: '1.0.0',
  tier: 'declarative' as const,
  permissions: ['event.read'],
  ui_slots: [{
    page_id: 'feed',
    title: 'Owner matrix feed',
    icon: 'table-2',
    kind: 'declarative',
    layout: 'list',
    permissions: ['event.read', 'todo.read'],
    blocks: [{
      type: 'table',
      columns: ['event_ref', 'todo_ref'],
      rows: [{ event_ref: 'event-a', todo_ref: 'todo-a' }],
    }],
  }],
};

function restoreEnv() {
  for (const [key, value] of Object.entries({
    PA_AUTH_MODE: savedEnv.authMode,
    NODE_ENV: savedEnv.nodeEnv,
    PA_TRUST_PROXY_AUTH: savedEnv.trustProxy,
    PA_OWNER_REF: savedEnv.ownerRef,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

async function start() {
  const control = createSeededControlPlane(undefined, 'alice');
  await control.office.plugins.installPlugin('alice', pluginManifest);
  control.office.plugins.enablePlugin('alice', 'owner-matrix-page');
  const server = createServer(control, 0);
  servers.push(server);
  return { control, base: `http://localhost:${server.port}` };
}

async function json<T>(base: string, path: string, headers: Record<string, string>) {
  const response = await fetch(`${base}${path}`, { headers: { accept: 'application/json', ...headers } });
  return { response, body: (await response.json()) as T };
}

function ownerHeaders(mode: 'dev_owner' | 'proxy', owner: string): Record<string, string> {
  return mode === 'proxy' ? { 'x-authenticated-user': owner } : { 'x-user-ref': owner };
}

async function assertOwnerMatrix(mode: 'dev_owner' | 'proxy') {
  process.env.PA_AUTH_MODE = mode;
  process.env.NODE_ENV = 'test';
  if (mode === 'proxy') process.env.PA_TRUST_PROXY_AUTH = 'true';
  const { control, base } = await start();
  control.store.emit('owner.matrix', 'owner-matrix', { owner_ref: 'alice' }, { owner: 'alice' });

  const alice = ownerHeaders(mode, 'alice');
  const bob = ownerHeaders(mode, 'bob');
  const alicePlugins = await json<{ plugins: Array<{ id: string }> }>(base, '/v1/plugins', alice);
  expect(alicePlugins.response.status).toBe(200);
  expect(alicePlugins.body.plugins.map((plugin) => plugin.id)).toContain('owner-matrix-page');

  const aliceSlots = await json<{ slots: Array<{ blocks?: Array<{ rows?: Array<Record<string, unknown>> }> }> }>(base, '/v1/page-slots', alice);
  expect(aliceSlots.response.status).toBe(200);
  const row = aliceSlots.body.slots[0]?.blocks?.[0]?.rows?.[0];
  expect(row && 'event_ref' in row).toBe(true);
  expect(row && 'todo_ref' in row).toBe(false);

  const bobPlugins = await json<{ plugins: Array<{ id: string }> }>(base, '/v1/plugins', bob);
  expect(bobPlugins.response.status).toBe(200);
  expect(bobPlugins.body.plugins).toEqual([]);
  const bobPlugin = await json(base, '/v1/plugins/owner-matrix-page', bob);
  expect(bobPlugin.response.status).toBe(404);
  const bobSlots = await json<{ slots: unknown[] }>(base, '/v1/page-slots', bob);
  expect(bobSlots.response.status).toBe(200);
  expect(bobSlots.body.slots).toEqual([]);

  const aliceTeams = await json<{ team_ref: string }[]>(base, '/v1/agent-teams', alice);
  expect(aliceTeams.response.status).toBe(200);
  expect(aliceTeams.body.some((team) => team.team_ref === 'team_daily_steward')).toBe(true);
  const bobTeam = await json(base, '/v1/agent-teams/team_daily_steward', bob);
  expect(bobTeam.response.status).toBe(404);

  const aliceEvents = await json<{ events: Array<{ correlation: Record<string, string> }> }>(base, '/v1/ui/events?cursor=0', alice);
  expect(aliceEvents.response.status).toBe(200);
  expect(aliceEvents.body.events.some((event) => event.correlation.owner_ref === 'alice')).toBe(true);
  const bobEvents = await json<{ events: Array<{ correlation: Record<string, string> }> }>(base, '/v1/ui/events?cursor=0', bob);
  expect(bobEvents.response.status).toBe(200);
  expect(bobEvents.body.events).toEqual([]);
}

describe('owner/auth/permission matrix', () => {
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop();
    authStore.reset();
    restoreEnv();
  });

  test('dev_owner isolates plugin, page-slot, team, and SSE projections', async () => {
    await assertOwnerMatrix('dev_owner');
  });

  test('proxy isolates plugin, page-slot, team, and SSE projections', async () => {
    await assertOwnerMatrix('proxy');
  });

  test('session covers plugin, page-slot, team, and SSE while ignoring owner spoofing', async () => {
    process.env.PA_AUTH_MODE = 'session';
    process.env.NODE_ENV = 'test';
    const { control, base } = await start();
    control.store.emit('owner.matrix', 'owner-matrix', { owner_ref: 'alice' }, { owner: 'alice' });
    const issuedAlice = authStore.bootstrap('alice', 'matrix-device-alice');
    const issuedBob = authStore.bootstrap('bob', 'matrix-device-bob');
    const sessionAlice = { authorization: `Bearer ${issuedAlice.token}`, 'x-user-ref': 'bob' };
    const sessionBob = { authorization: `Bearer ${issuedBob.token}`, 'x-user-ref': 'alice' };

    const plugins = await json<{ plugins: Array<{ id: string }> }>(base, '/v1/plugins', sessionAlice);
    expect(plugins.response.status).toBe(200);
    expect(plugins.body.plugins.map((plugin) => plugin.id)).toContain('owner-matrix-page');
    const slots = await json<{ slots: Array<{ blocks?: Array<{ rows?: Array<Record<string, unknown>> }> }> }>(base, '/v1/page-slots', sessionAlice);
    expect(slots.response.status).toBe(200);
    const row = slots.body.slots[0]?.blocks?.[0]?.rows?.[0];
    expect(row && 'event_ref' in row).toBe(true);
    expect(row && 'todo_ref' in row).toBe(false);
    const teams = await json<{ team_ref: string }[]>(base, '/v1/agent-teams', sessionAlice);
    expect(teams.response.status).toBe(200);
    expect(teams.body.some((team) => team.team_ref === 'team_daily_steward')).toBe(true);
    const events = await json<{ events: Array<{ correlation: Record<string, string> }> }>(base, '/v1/ui/events?cursor=0', sessionAlice);
    expect(events.response.status).toBe(200);
    expect(events.body.events.some((event) => event.correlation.owner_ref === 'alice')).toBe(true);

    const bobPlugins = await json<{ plugins: Array<{ id: string }> }>(base, '/v1/plugins', sessionBob);
    expect(bobPlugins.response.status).toBe(200);
    expect(bobPlugins.body.plugins).toEqual([]);
    const bobSlots = await json<{ slots: unknown[] }>(base, '/v1/page-slots', sessionBob);
    expect(bobSlots.response.status).toBe(200);
    expect(bobSlots.body.slots).toEqual([]);
    const bobTeam = await json(base, '/v1/agent-teams/team_daily_steward', sessionBob);
    expect(bobTeam.response.status).toBe(404);
    const bobEvents = await json<{ events: unknown[] }>(base, '/v1/ui/events?cursor=0', sessionBob);
    expect(bobEvents.response.status).toBe(200);
    expect(bobEvents.body.events).toEqual([]);

    const unknown = await json(base, '/v1/page-slots', { authorization: 'Bearer invalid-owner-token', 'x-user-ref': 'alice' });
    expect(unknown.response.status).toBe(401);
  });

  test('production dev_owner and untrusted proxy fail closed', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PA_AUTH_MODE = 'dev_owner';
    const dev = await start();
    const devResponse = await fetch(`${dev.base}/v1/page-slots`, { headers: { 'x-user-ref': 'alice' } });
    expect(devResponse.status).toBe(503);

    process.env.PA_AUTH_MODE = 'proxy';
    delete process.env.PA_TRUST_PROXY_AUTH;
    const proxy = await start();
    const proxyResponse = await fetch(`${proxy.base}/v1/page-slots`, { headers: { 'x-authenticated-user': 'alice' } });
    expect(proxyResponse.status).toBe(503);
  });
});
