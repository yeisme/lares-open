import { afterEach, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer } from '../src/core.js';

const owner = 'herdr-cas-owner';
const foreign = 'herdr-cas-foreign';
const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });

test('Herdr takeover and handback use owner-scoped CAS and idempotent replay', async () => {
  const control = createSeededControlPlane(undefined, owner);
  const server = createServer(control, 0);
  servers.push(server);
  const call = (who: string, pane: string, action: 'takeover' | 'handback', body: unknown, key: string) => fetch('http://127.0.0.1:' + server.port + '/v1/herdr/panes/' + pane + '/' + action, { method: 'POST', headers: { 'x-user-ref': who, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
  const first = await call(owner, 'pane_pa_lead_01', 'takeover', { expected_controller_owner: 'controller_primary_tui' }, 'cas-1');
  expect(first.status).toBe(200);
  const firstBody = await first.json() as any;
  expect(firstBody.controller_owner).toBe(owner);
  const replay = await call(owner, 'pane_pa_lead_01', 'takeover', { expected_controller_owner: 'controller_primary_tui' }, 'cas-1');
  expect(replay.status).toBe(200);
  expect((await replay.json()).controller_owner).toBe(owner);
  const stale = await call(owner, 'pane_pa_lead_01', 'handback', { expected_controller_owner: 'controller_primary_tui' }, 'cas-stale');
  expect(stale.status).toBe(409);
  expect((await stale.json()).error.details.controller_owner).toBe(owner);
  const foreignAttempt = await call(foreign, 'pane_pa_lead_01', 'handback', { expected_controller_owner: owner }, 'cas-foreign');
  expect(foreignAttempt.status).toBe(404);
  const handback = await call(owner, 'pane_pa_lead_01', 'handback', { expected_controller_owner: owner }, 'cas-2');
  expect(handback.status).toBe(200);
  expect((await handback.json()).controller_owner).toBe('controller_primary_tui');
  control.store.deviceLocked.set(owner, true);
  const locked = await call(owner, 'pane_pa_lead_01', 'takeover', { expected_controller_owner: 'controller_primary_tui' }, 'cas-locked');
  expect(locked.status).toBe(423);
});
