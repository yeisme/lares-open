import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';
import { pruneFleetIdempotency } from '../src/fleet/routes.js';
import { SshManager, REMOTE_BIN_DIR } from '../src/fleet/ssh-manager.js';
import { issueTerminalTicket, redeemTerminalTicket } from '../src/fleet/ticket.js';
import { requestToken, resolveOwner } from '../src/http/auth.js';
import { makeFleetSandbox, sleep, waitFor } from './helpers/fleet-env.js';

const sb = makeFleetSandbox();
const control = new ControlPlane();
const hub = fleetFor(control);
let server: ReturnType<typeof createServer>;
let n = 0;
const call = (path: string, init: RequestInit & { idem?: string | false } = {}) => {
  const { idem, ...rest } = init;
  const headers: Record<string, string> = { 'x-user-ref': 'alice', 'content-type': 'application/json' };
  if (idem !== false && rest.method && rest.method !== 'GET') headers['idempotency-key'] = idem ?? `h${++n}`;
  return fetch(`http://localhost:${server.port}${path}`, { ...rest, headers });
};
const post = async (path: string, body: unknown, idem?: string | false) => { const r = await call(path, { method: 'POST', body: JSON.stringify(body), idem }); return { status: r.status, body: await r.json() as any, headers: r.headers }; };
const withAuthMode = async <T>(mode: string, fn: () => T | Promise<T>): Promise<T> => {
  const saved = process.env.PA_AUTH_MODE;
  process.env.PA_AUTH_MODE = mode;
  try { return await fn(); } finally { if (saved === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = saved; }
};
const binDir = () => join(sb.home, REMOTE_BIN_DIR);
const distBin = (name = 'lares-node-linux-amd64') => join(process.env.LARES_NODE_DIST!, name);
const sha256 = (p: string) => new Bun.CryptoHasher('sha256').update(readFileSync(p)).digest('hex');

beforeAll(async () => {
  sb.apply();
  server = createServer(control, 0);
  await hub.start('alice');
  await waitFor(() => hub.machines('alice')[0]?.state === 'connected', 8000, 'local connected');
  const mk = (id: string, status: string) => ({ terminal_id: id, agent: 'claude', status, cwd: '/work/lares', title: id, updated_at: new Date().toISOString() });
  for (const [id, st] of [['w1', 'working'], ['b1', 'blocked'], ['d1', 'done']] as const) {
    await hub.testRt('mach_local')!.link!.request('test.emit', { event: 'agent.status', data: { agent: mk(id, st) } });
  }
  await waitFor(() => { try { return hub.thread('alice', 'thr_mach_local_d1') && hub.thread('alice', 'thr_mach_local_b1'); } catch { return false; } }, 5000, 'seeded threads');
});
afterAll(async () => { await hub.stop(); server.stop(); sb.restore(); });

describe('fleet idempotency expiry', () => {
  test('a key replays inside the TTL and runs again once expired; prune drops only expired fleet keys', async () => {
    const a = await post('/v1/fleet/threads/thr_mach_local_d1/settle', {}, 'ttl-1');
    expect(a.status).toBe(200);
    expect((await post('/v1/fleet/threads/thr_mach_local_d1/settle', {}, 'ttl-1')).headers.get('idempotency-replayed')).toBe('true');
    const store = control.store.mutationIdempotency;
    const scope = [...store.keys()].find((k) => k.startsWith('alice:fleet:') && k.endsWith(':ttl-1'))!;
    (store.get(scope)!.result as { at: number }).at = Date.now() - 25 * 3_600_000;
    const again = await post('/v1/fleet/threads/thr_mach_local_d1/settle', {}, 'ttl-1');
    expect(again.headers.get('idempotency-replayed')).toBeNull();
    expect(again.status).toBe(409); // it really ran again: the thread is already settled
    expect(store.has(scope)).toBe(false); // the expired record is gone, nothing new stored for a failure

    store.set('alice:fleet:old:k', { digest: 'null', result: { status: 200, body: {}, at: 0 } });
    store.set('alice:other:k', { digest: 'null', result: { status: 200, body: {} } });
    expect(pruneFleetIdempotency(store)).toBe(1);
    expect(store.has('alice:fleet:old:k')).toBe(false);
    expect(store.has('alice:other:k')).toBe(true);
  });
});

describe('fleet terminal tickets', () => {
  test('POST .../ticket needs no Idempotency-Key, is thread-checked and returns a short expiry', async () => {
    const r = await post('/v1/fleet/terminals/thr_mach_local_b1/ticket', {}, false);
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.body).toMatchObject({ schema: 'lares.fleet.terminal_ticket.v1', ticket: expect.stringMatching(/^ftk_/) });
    expect(Date.parse(r.body.expires_at) - Date.now()).toBeLessThanOrEqual(30_000);
    expect((await post('/v1/fleet/terminals/thr_nope/ticket', {}, false)).status).toBe(404);
  });

  test('session auth: a ticket opens the stream once, only for its thread, only before expiry', async () => {
    const stream = (t: string, ref = 'thr_mach_local_b1') => new Request(`http://x/v1/fleet/terminals/${ref}/stream?ticket=${t}`);
    await withAuthMode('session', () => {
      const t1 = issueTerminalTicket('alice', 'thr_mach_local_b1').ticket;
      expect(resolveOwner(stream(t1))).toBe('alice');
      expect(() => resolveOwner(stream(t1))).toThrow(/ticket is invalid/);
      const t2 = issueTerminalTicket('alice', 'thr_mach_local_b1').ticket;
      expect(() => resolveOwner(stream(t2, 'thr_mach_local_w1'))).toThrow(/ticket is invalid/);
      expect(() => resolveOwner(stream(t2))).toThrow(/ticket is invalid/); // consumed by the wrong-thread attempt
      expect(() => resolveOwner(new Request('http://x/v1/fleet/threads?ticket=x'))).toThrow(/device token/);
    });
    // dev_owner: the web client opens `?ticket=` without user_ref, so the ticket alone identifies the owner
    await withAuthMode('dev_owner', () => {
      const t4 = issueTerminalTicket('alice', 'thr_mach_local_b1').ticket;
      expect(resolveOwner(stream(t4))).toBe('alice');
      expect(() => resolveOwner(stream(t4))).toThrow(/ticket is invalid/);
    });
    // proxy: the proxy identity is authoritative; a ticket never stands in for it
    await withAuthMode('proxy', () => {
      const t5 = issueTerminalTicket('alice', 'thr_mach_local_b1').ticket;
      expect(() => resolveOwner(stream(t5))).toThrow(/trusted proxy identity/);
    });
    const t3 = issueTerminalTicket('alice', 'thr_mach_local_b1', 1_000).ticket;
    expect(redeemTerminalTicket(new URL(`http://x/v1/fleet/terminals/thr_mach_local_b1/stream?ticket=${t3}`), 1_000 + 30_001)).toBeUndefined();
  });

  test('the terminal stream no longer accepts a device token in the URL', () => {
    expect(requestToken(new Request('http://x/v1/fleet/terminals/thr_a/stream?access_token=tok'))).toBeUndefined();
    expect(requestToken(new Request('http://x/v1/ui/events?access_token=tok'))).toBe('tok');
  });

  test('a real WebSocket upgrade authenticates with the ticket in session mode', async () => {
    const { ticket } = (await post('/v1/fleet/terminals/thr_mach_local_b1/ticket', {}, false)).body;
    await withAuthMode('session', async () => {
      const ws = new WebSocket(`ws://localhost:${server.port}/v1/fleet/terminals/thr_mach_local_b1/stream?ticket=${ticket}`);
      const got: any[] = [];
      ws.onmessage = (e) => got.push(JSON.parse(String(e.data)));
      await waitFor(() => got.find((m) => m.type === 'frame'), 5000, 'frame via ticket');
      ws.close();
      const replay = new WebSocket(`ws://localhost:${server.port}/v1/fleet/terminals/thr_mach_local_b1/stream?ticket=${ticket}`);
      const opened = await new Promise<boolean>((r) => { replay.onopen = () => r(true); replay.onerror = () => r(false); replay.onclose = () => r(false); });
      expect(opened).toBe(false);
    });
    await sleep(100);
  });
});

describe('fleet node install: digest pinning and pruning', () => {
  const steps = () => () => undefined;

  test('install pins the first digest per version, refuses a changed binary and a stale sidecar', async () => {
    const ssh = new SshManager(sb.fleet);
    process.env.LARES_NODE_VERSION = '0.5.0';
    await ssh.install('devbox', steps());
    const pins = JSON.parse(readFileSync(join(sb.fleet, 'node-digests.json'), 'utf8'));
    expect(pins['0.5.0/linux-amd64']).toBe(sha256(distBin()));
    const original = readFileSync(distBin());
    try {
      writeFileSync(distBin(), `${original}\n# rebuilt\n`);
      await expect(ssh.install('devbox', steps())).rejects.toMatchObject({ code: 'digest_changed' });
      writeFileSync(`${distBin()}.sha256`, `${'0'.repeat(64)}  lares-node-linux-amd64\n`);
      process.env.LARES_NODE_VERSION = '0.5.1';
      await expect(ssh.install('devbox', steps())).rejects.toMatchObject({ code: 'checksum_mismatch' });
      writeFileSync(`${distBin()}.sha256`, `${sha256(distBin())}  lares-node-linux-amd64\n`);
      await ssh.install('devbox', steps(), { requirePinned: true });
      require('node:fs').rmSync(`${distBin()}.sha256`);
      process.env.LARES_NODE_VERSION = '0.5.2';
      await expect(ssh.install('devbox', steps(), { requirePinned: true })).rejects.toMatchObject({ code: 'digest_unpinned' });
    } finally {
      writeFileSync(distBin(), original);
      require('node:fs').rmSync(`${distBin()}.sha256`, { force: true });
      process.env.LARES_NODE_VERSION = '0.1.0';
    }
  });

  test('after install only the current binary and one previous remain', async () => {
    const ssh = new SshManager(sb.fleet);
    const old = Date.now() / 1000 - 3600;
    for (const [i, v] of ['0.0.1', '0.0.2', '0.0.3'].entries()) {
      const p = join(binDir(), `lares-node-${v}`);
      writeFileSync(p, 'old');
      utimesSync(p, old + i * 60, old + i * 60);
    }
    writeFileSync(join(binDir(), 'lares-node-9.9.9.tmp'), 'partial');
    process.env.LARES_NODE_VERSION = '0.6.0';
    try { await ssh.install('devbox', steps()); } finally { process.env.LARES_NODE_VERSION = '0.1.0'; }
    const left = readdirSync(binDir()).sort();
    expect(left).toContain('lares-node-0.6.0');
    expect(left).toContain('lares-node-9.9.9.tmp'); // an in-flight upload is never pruned
    expect(left.filter((f) => !f.endsWith('.tmp'))).toHaveLength(2);
    expect(existsSync(join(binDir(), 'lares-node-0.0.1'))).toBe(false);
  });

  test('automatic update without a .sha256 sidecar leaves the machine degraded instead of replacing it', async () => {
    const p = await post('/v1/fleet/machines/probe', { ssh_target: 'devbox', label: 'dev' });
    const ok = await post('/v1/fleet/machines', { probe_ref: p.body.probe_ref, confirm_fingerprint: p.body.host_key_fingerprint });
    const ref = ok.body.machine.machine_ref;
    await waitFor(() => hub.machines('alice').find((m) => m.machine_ref === ref)?.state === 'connected', 15000, 'ssh machine connected');
    process.env.LARES_NODE_VERSION = '0.7.0';
    try {
      await hub.testRt(ref)!.link!.request('test.exit').catch(() => undefined);
      await waitFor(() => hub.machines('alice').find((m) => m.machine_ref === ref)?.state_reason?.startsWith('digest_unpinned'), 15000, 'digest_unpinned');
      const m = hub.machines('alice').find((x) => x.machine_ref === ref)!;
      expect(m.state).toBe('degraded');
      expect(existsSync(join(binDir(), 'lares-node-0.7.0'))).toBe(false);
    } finally { process.env.LARES_NODE_VERSION = '0.1.0'; }
  });
});
