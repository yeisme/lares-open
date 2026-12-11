import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ControlPlane, createServer, type Run } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { fleetFor, LOCAL_REF } from '../src/fleet/service.js';
import type { MachineDoc, Sample } from '../src/fleet/types.js';

let control: ControlPlane;
let api: ReturnType<typeof createServer>;
const previous = { PA_AUTH_MODE: process.env.PA_AUTH_MODE, LARES_FLEET_ENABLED: process.env.LARES_FLEET_ENABLED,
  LARES_FLEET_FIXTURE: process.env.LARES_FLEET_FIXTURE, LARES_NODE_BIN: process.env.LARES_NODE_BIN };

beforeEach(() => {
  Object.assign(process.env, { PA_AUTH_MODE: 'dev_owner', LARES_FLEET_ENABLED: 'true', LARES_FLEET_FIXTURE: '0', LARES_NODE_BIN: '/nonexistent/lares-node-test' });
  control = new ControlPlane();
  api = createServer(control, 0);
});
afterEach(async () => {
  await api.stop(true);
  await fleetFor(control).stop();
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

async function call(path: string, method = 'GET', data?: object, owner = 'alice', key: string = crypto.randomUUID()) {
  const res = await fetch('http://127.0.0.1:' + api.port + '/v1/fleet/' + path, {
    method, headers: { 'content-type': 'application/json', 'x-user-ref': owner, 'idempotency-key': key }, body: data && JSON.stringify(data),
  });
  return { status: res.status, body: await res.json(), replay: res.headers.get('idempotency-replayed') };
}
const target = (port: number) => ({ address: '127.0.0.1', port, protocol: 'http' });
const probe = (input: object) => call('hosts/probe', 'POST', input);

test('HTTP identifies the actual Lares health response, Herdr JSON and HTML previews; rejection and redirects fail closed', async () => {
  const real = await probe(target(api.port!));
  expect(real.status).toBe(200);
  expect(real.body).toMatchObject({ reachable: true, discovered_services: [{ kind: 'lares-api', healthy: true, path: '/healthz' }] });
  expect(real.body.rtt_ms).toBeGreaterThanOrEqual(0);
  const peer = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    switch (new URL(req.url).pathname) {
      case '/herdr': return Response.json({ service: 'herdr' });
      case '/go': return Response.redirect('http://127.0.0.1:' + api.port + '/healthz');
      case '/': return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
      default: return new Response(null, { status: 403 });
    }
  } });
  const t = target(peer.port!);
  try {
    expect((await probe(t)).body.discovered_services[0].kind).toBe('web-preview');
    expect((await probe({ ...t, base_path: '/herdr' })).body.discovered_services[0].kind).toBe('herdr');
    expect((await probe({ ...t, base_path: '/go' })).body).toMatchObject({ reachable: false, error_code: 'http_302', discovered_services: [] });
    expect((await probe({ ...t, base_path: '/private' })).body).toMatchObject({ reachable: false, error_code: 'http_403' });
    expect((await probe({ ...t, address: 'example.org/path' })).status).toBe(400);
    expect((await probe({ ...t, base_path: '//elsewhere' })).status).toBe(400);
    expect((await probe({ ...t, tls_verify: 'false' })).status).toBe(400);
  } finally { await peer.stop(true); }
  const down = await probe(t);
  expect(down.body).toMatchObject({ reachable: false, discovered_services: [], error_code: 'connection_refused', error_message: expect.any(String) });
  expect((await call('hosts/connect', 'POST', t)).status).toBe(502);
  expect((await call('hosts/direct')).body.hosts).toHaveLength(0);
});

test('TCP transport, SSH identification and an absolute handshake deadline use real loopback sockets', async () => {
  let banner = true;
  const socket = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { open(peer) { if (banner) peer.write('SSH-2.0-loopback\r\n'); }, data() {} } });
  try {
    const t = target(socket.port);
    expect((await probe({ ...t, protocol: 'ssh' })).body.discovered_services[0].kind).toBe('ssh');
    banner = false;
    expect((await probe({ ...t, protocol: 'lares-node' })).body).toMatchObject({ reachable: true, discovered_services: [{ kind: 'custom' }] });
    expect((await probe({ ...t, protocol: 'ssh', timeout_ms: 80 })).body).toMatchObject({ reachable: false, error_code: 'timeout' });
  } finally { socket.stop(true); }
});

test('HTTPS rejects self-signed peers by default; WS requires an upgrade', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fleet-probe-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' });
    const secure = Bun.serve({ port: 0, hostname: '127.0.0.1', tls: { cert: readFileSync(join(dir, 'cert')), key: readFileSync(join(dir, 'key')) }, fetch: () => Response.json({ service: 'herdr' }) });
    try {
      const t = { ...target(secure.port!), protocol: 'https', base_path: '/' };
      expect((await probe(t)).body).toMatchObject({ reachable: false, tls_valid: false, error_code: 'tls_error' });
      expect((await probe({ ...t, tls_verify: false })).body).toMatchObject({ reachable: true, tls_valid: false, discovered_services: [{ kind: 'herdr' }] });
    } finally { await secure.stop(true); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const ws = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req, server) { if (server.upgrade(req)) return; return new Response(); }, websocket: { message() {} } });
  try {
    expect((await probe({ ...target(ws.port!), protocol: 'ws' })).body.reachable).toBe(true);
    expect((await probe({ ...target(api.port!), protocol: 'ws', base_path: '/healthz' })).body.reachable).toBe(false);
  } finally { await ws.stop(true); }
});

test('direct CRUD isolates owners, replays creates, rejects failed replacements, and survives a store reload', async () => {
  const hub = fleetFor(control);
  const db = await createPgliteAssistantDb(':memory:');
  try {
    await hub.store.attach(db.db);
    const input = { ...target(api.port!), host_ref: 'studio', label: 'Studio' };
    const created = await call('hosts/connect', 'POST', { ...input, services: [{ kind: 'ssh' }] }, 'alice', 'studio-create');
    expect(created.status).toBe(201);
    expect(created.body.services[0].kind).toBe('lares-api');
    expect(created.body).toMatchObject({ ...input, probe_status: 'reachable', tls_verify: true, auth_type: 'none' });
    expect((await call('hosts/connect', 'POST', input, 'alice', 'studio-create')).replay).toBe('true');
    expect((await call('hosts/connect', 'POST', input)).status).toBe(409);
    expect((await call('hosts/direct', 'GET', undefined, 'bob')).body.hosts).toEqual([]);
    expect((await call('hosts')).body.hosts).toEqual([created.body]);
    const path = 'hosts/studio/endpoint';
    expect((await call(path, 'PATCH', { label: 'No' }, 'bob')).status).toBe(404);
    expect((await call(path, 'PATCH', { base_path: '/does-not-exist' })).status).toBe(502);
    expect((await call('hosts/direct')).body.hosts).toEqual([created.body]);
    const updated = await call(path, 'PATCH', { label: 'Renamed', base_path: '/healthz' });
    expect(updated.body).toMatchObject({ label: 'Renamed', address: input.address, base_path: '/healthz' });
    await hub.store.settle();
    const restored = fleetFor(new ControlPlane());
    await restored.store.attach(db.db);
    expect(restored.directHosts('alice')).toEqual([updated.body]);
    const stats = (await call('stats?host_ref=studio')).body;
    expect(stats.hosts[0]).toMatchObject({ online: true, cpu_pct: -1, mem_pct: -1, disk_pct: -1, total_cost_usd: -1, total_tokens: -1, series: [] });
    expect(stats.totals.hosts_total).toBe(1);
    expect((await call(path, 'DELETE', undefined, 'bob')).status).toBe(404);
    expect((await call(path, 'DELETE')).status).toBe(200);
    expect((await call('hosts/direct')).body.hosts).toEqual([]);
    expect((await call('stats?host_ref=studio')).status).toBe(404);
    await hub.store.settle();
  } finally { await db.close(); }
});

test('24h/7d stats use sampled activity, owner-scoped runs, usage timestamps, and weighted fleet totals', async () => {
  const hub = fleetFor(control);
  const remote: MachineDoc = { machine_ref: 'mach_lab', label: 'Lab', kind: 'server', is_local: false, is_hub: false, executor: 'herdr', runtimes: [], state: 'offline' };
  hub.store.put('machine', remote.machine_ref, 'alice', remote);
  await hub.start('alice');
  hub.createForward('alice', { machine_ref: remote.machine_ref, remote_port: 7080, exposure: 'desktop_local' });
  const now = Date.now();
  const lately = now - 3_600_000;
  const earlier = now - 3 * 86_400_000;
  const iso = (at: number) => new Date(at).toISOString();
  const sample = (at: number, cpu: number): Sample => ({ at: iso(at), cpu_pct: cpu, mem_pct: 50, disk_pct: 60, load1: 0, ncpu: 2, uptime_s: 100 });
  hub.store.recordStats('alice', LOCAL_REF, sample(earlier, 11), 7, 6);
  hub.store.recordStats('alice', LOCAL_REF, sample(lately, 20), 2, 1);
  hub.store.recordStats('alice', remote.machine_ref, sample(lately, 40), 4, 3);
  function run(ref: string, machine: string, status: Run['status'], ms: number, at = lately, owner = 'alice') {
    control.store.runs.set(ref, { ref, owner_ref: owner, goal_ref: 'goal_test', role: 'lead', status, trigger: 'manual',
      idempotency_key: ref, bot_ref: 'bot_' + ref, revision: 1, created_at: iso(at), updated_at: iso(at + ms) });
    control.botSessions.create({ owner_ref: owner, run_ref: ref, bot_ref: 'bot_' + ref, runtime_ref: 'rt_pa_native', machine_ref: machine });
    control.usage.recordUsage(owner, { run_ref: ref, runtime_kind: 'pa_native', at: iso(at + ms), input_tokens: 100, output_tokens: 5, cost_minor: 12, currency: 'USD', cost_state: 'actual' });
  }
  run('r1', 'local', 'completed', 200);
  run('r2', remote.machine_ref, 'failed', 500);
  run('r3', remote.machine_ref, 'failed', 800);
  run('r4', remote.machine_ref, 'unknown', 400);
  run('r5', 'local', 'completed', 300, earlier);
  run('foreign', remote.machine_ref, 'completed', 600, lately, 'bob');
  // A metered call inside the window can belong to a run started before it.
  control.usage.recordUsage('alice', { run_ref: 'r5', runtime_kind: 'pa_native', at: iso(lately), input_tokens: 4, output_tokens: 0, cost_minor: 1, currency: 'USD', cost_state: 'actual' });
  const single = (await call('stats?host_ref=' + LOCAL_REF)).body;
  expect(single.range).toBe('24h');
  expect(single.hosts).toHaveLength(1);
  expect(single.hosts[0]).toMatchObject({ agent_run_count: 1, agent_success_rate: 1, avg_duration_ms: 200, total_tokens: 109, total_cost_usd: 0.13,
    rtt_ms: -1, active_forwards: 0, series: [{ cpu_pct: 20, disk_pct: 60, active_ptys: 2, active_agents: 1 }] });
  const daily = (await call('stats?range=24h')).body;
  expect(daily.totals).toMatchObject({ hosts_total: 2, hosts_online: 0, agent_run_count: 4, agent_success_rate: 1 / 3, avg_duration_ms: 500,
    total_tokens: 424, total_cost_usd: 0.49, active_forwards: 1, series: [{ cpu_pct: 30, disk_pct: 60, active_ptys: 6, active_agents: 4 }] });
  const weekly = (await call('stats?range=7d')).body;
  expect(weekly.totals).toMatchObject({ agent_run_count: 5, agent_success_rate: 0.5, avg_duration_ms: 450, total_tokens: 529, total_cost_usd: 0.61 });
  expect(weekly.hosts.find((h: { host_ref: string }) => h.host_ref === LOCAL_REF).series.map((p: { active_ptys: number }) => p.active_ptys)).toEqual([7, 2]);
  control.usage.recordUsage('alice', { runtime_kind: 'pa_native', route_ref: 'route', run_ref: 'r2', cost_state: 'unknown', at: iso(lately) });
  expect((await call('stats')).body.totals).toMatchObject({ total_cost_usd: -1, total_tokens: -1 });
  expect((await call('stats?host_ref=' + LOCAL_REF)).body.totals.total_cost_usd).toBe(0.13);
  expect((await call('stats?range=90d')).status).toBe(400);
  expect((await call('stats?host_ref=mach_lab', 'GET', undefined, 'bob')).status).toBe(404);
});

test('node stdio events retain historical PTY counts through removal, observability loss and reload', async () => {
  const { makeFleetSandbox, waitFor } = await import('./helpers/fleet-env.js');
  const sb = makeFleetSandbox();
  const hub = fleetFor(control);
  const db = await createPgliteAssistantDb(':memory:');
  sb.apply();
  try {
    await hub.store.attach(db.db);
    await hub.start('alice');
    const rt = await waitFor(() => hub.testRt(LOCAL_REF)?.doc.state === 'connected' && hub.testRt(LOCAL_REF));
    await hub.refreshAgents(rt);
    const emit = (event: string, data: object) => rt.link!.request('test.emit', { event, data });
    const t = Date.now() - 4 * 3_600_000;
    const at = (offset: number) => new Date(t + offset * 60000).toISOString();
    const sample = (offset: number) => emit('sample', { at: at(offset), cpu_pct: 10, mem_pct: 22, disk_pct: 30, load1: 0.1, ncpu: 4, uptime_s: 100 });
    await emit('agent.status', { agent: { terminal_id: 'a', agent: 'claude', status: 'working', updated_at: at(0) } });
    await sample(0);
    await emit('agent.removed', { terminal_id: 'a' });
    await sample(15);
    await emit('observability', { state: 'observability_disconnected' });
    await sample(30);
    const series = (await call('stats?range=7d&host_ref=mach_local')).body.hosts[0].series;
    expect(series.slice(0, 3)).toMatchObject([{ active_ptys: 1, active_agents: 1 }, { active_ptys: 0, active_agents: 0 }, { active_ptys: -1, active_agents: -1 }]);
    await hub.store.settle();
    const restored = fleetFor(new ControlPlane());
    await restored.store.attach(db.db);
    expect(restored.store.statsPoints('alice', LOCAL_REF, t - 1000, t + 31 * 60000)).toEqual(series.slice(0, 3));
    expect(restored.store.statsPoints('bob', LOCAL_REF, t - 1000, Date.now())).toEqual([]);
  } finally {
    await hub.stop();
    sb.restore();
    rmSync(sb.root, { recursive: true, force: true });
    await db.close();
  }
});
