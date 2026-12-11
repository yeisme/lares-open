import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';
import { makeFleetSandbox, waitFor } from './helpers/fleet-env.js';

// Both fake nodes report the same machine_id, as when the Hub machine is also added over SSH.
const sb = makeFleetSandbox();
const control = new ControlPlane();
const hub = fleetFor(control);
let server: ReturnType<typeof createServer>;
let n = 0;
const post = async (p: string, body: unknown) => {
  const r = await fetch(`http://localhost:${server.port}${p}`, { method: 'POST', body: JSON.stringify(body), headers: { 'x-user-ref': 'alice', 'content-type': 'application/json', 'idempotency-key': `d${++n}` } });
  return { status: r.status, body: await r.json() as any };
};

beforeAll(async () => {
  sb.apply();
  sb.setMachineId('same-host');
  server = createServer(control, 0);
  await hub.start('alice');
  await waitFor(() => hub.machines('alice')[0]?.state === 'connected', 8000, 'local');
});
afterAll(async () => { await hub.stop(); server.stop(); sb.restore(); });

describe('fleet duplicate machine', () => {
  test('a second registration of the same host is parked in error and projects no threads', async () => {
    const p = await post('/v1/fleet/machines/probe', { ssh_target: 'devbox' });
    const ok = await post('/v1/fleet/machines', { probe_ref: p.body.probe_ref, confirm_fingerprint: p.body.host_key_fingerprint });
    expect(ok.status).toBe(201);
    const ref = ok.body.machine.machine_ref as string;
    await waitFor(() => hub.machines('alice').find((m) => m.machine_ref === ref)?.state === 'error', 15000, 'duplicate parked');
    const m = hub.machines('alice').find((x) => x.machine_ref === ref)!;
    expect(m.state_reason).toMatch(/^duplicate_machine: /);
    expect(hub.threadList('alice', { machine: ref })).toEqual([]);
    expect(hub.machines('alice').find((x) => x.is_local)!.state).toBe('connected');
  }, 20000);
});
