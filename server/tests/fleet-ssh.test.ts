import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';
import { makeFleetSandbox, waitFor } from './helpers/fleet-env.js';

const sb = makeFleetSandbox();
const control = new ControlPlane();
const hub = fleetFor(control);
let server: ReturnType<typeof createServer>;
let n = 0;
const call = (path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, {
  ...init, headers: { 'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.method && init.method !== 'GET' ? { 'idempotency-key': `s${++n}` } : {}) },
});
const get = async (p: string) => (await call(p)).json() as Promise<any>;
const post = async (p: string, body: unknown) => { const r = await call(p, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
let sshRef = '';

beforeAll(async () => {
  sb.apply();
  server = createServer(control, 0);
  await hub.start('alice');
  await waitFor(() => hub.machines('alice')[0]?.state === 'connected', 8000, 'local');
});
afterAll(async () => { await hub.stop(); server.stop(); sb.restore(); });

describe('fleet ssh machines (fake ssh on PATH)', () => {
  test('probe returns fingerprint only; wrong confirmation is 409 and writes no known_hosts', async () => {
    const p = await post('/v1/fleet/machines/probe', { ssh_target: 'devbox', label: 'dev' });
    expect(p.status).toBe(200);
    expect(p.body.host_key_fingerprint).toMatch(/^SHA256:/);
    expect(p.body.host_key_type).toBe('ssh-ed25519');
    expect(p.body.known_hosts_line).toBeUndefined();
    const bad = await post('/v1/fleet/machines', { probe_ref: p.body.probe_ref, confirm_fingerprint: 'SHA256:wrong' });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('fingerprint_mismatch');
    expect(existsSync(join(sb.fleet, 'known_hosts'))).toBe(false);
    expect(hub.machines('alice').length).toBe(1);

    const ok = await post('/v1/fleet/machines', { probe_ref: p.body.probe_ref, confirm_fingerprint: p.body.host_key_fingerprint });
    expect(ok.status).toBe(201);
    sshRef = ok.body.machine.machine_ref;
    expect(ok.body.machine).toMatchObject({ state: 'installing', ssh_target: 'devbox', host_key_fingerprint: p.body.host_key_fingerprint, label: 'dev' });
    expect(readFileSync(join(sb.fleet, 'known_hosts'), 'utf8')).toContain('[fakehost]:22 ssh-ed25519');
    await waitFor(() => hub.machines('alice').find((m) => m.machine_ref === sshRef)?.state === 'connected', 15000, 'ssh machine connected');
    const m = hub.machines('alice').find((x) => x.machine_ref === sshRef)!;
    expect(m.install).toEqual({ step: 'done' });
    expect(m.node_version).toBe('0.1.0');
    expect(existsSync(join(sb.home, '.local/share/lares-node/bin/lares-node-0.1.0'))).toBe(true);
    expect(existsSync(join(sb.home, '.local/share/lares-node/bin/lares-node-0.1.0.tmp'))).toBe(false);
    // duplicate target
    const p2 = await post('/v1/fleet/machines/probe', { ssh_target: 'devbox' });
    expect((await post('/v1/fleet/machines', { probe_ref: p2.body.probe_ref, confirm_fingerprint: p2.body.host_key_fingerprint })).body.error.code).toBe('machine_exists');
  });

  test('ssh argv carries the hardened options', () => {
    const link = hub.testRt(sshRef)!.link!;
    expect(link.spec).toMatchObject({ transport: 'ssh', target: 'devbox' });
    // buildArgv is exercised by the live connection above; assert option set directly
    const { buildArgv } = require('../src/fleet/node-link.js');
    const argv: string[] = buildArgv(link.spec);
    for (const o of ['BatchMode=yes', 'PasswordAuthentication=no', 'StrictHostKeyChecking=yes', `UserKnownHostsFile=${sb.fleet}/known_hosts`, 'ControlMaster=auto', `ControlPath=${sb.fleet}/cm-%C`, 'ControlPersist=60', 'ServerAliveInterval=15']) expect(argv).toContain(o);
    expect(argv.slice(-3)).toEqual([expect.stringContaining('lares-node-0.1.0'), 'serve', '--stdio']);
  });

  test('move: bundle on source, apply on target, start with handoff prompt, source marked moved', async () => {
    const d = await post('/v1/fleet/threads', { machine_ref: 'mach_local', cwd: '/nope/lares', runtime: 'claude', prompt: 'build the thing', title: 'build' });
    expect(d.status).toBe(201);
    const src = d.body.thread.thread_ref as string;
    const mv = await post(`/v1/fleet/threads/${src}/move`, { target_machine_ref: sshRef });
    expect(mv.status).toBe(200);
    expect(mv.body.moved_from).toBe(src);
    expect(mv.body.thread).toMatchObject({ machine_ref: sshRef, status: 'running', title: 'build', runtime: 'claude' });
    const threads = (await get('/v1/fleet/threads')).threads;
    expect(threads.find((t: any) => t.thread_ref === src)).toMatchObject({ status: 'moved', moved_to: mv.body.thread.thread_ref });
    const calls = ((await hub.testRt(sshRef)!.link!.request('test.calls')) as any).calls;
    const apply = calls.find((c: any) => c.method === 'git.apply');
    expect(apply.params).toMatchObject({ bundle_b64: 'QUJD', branch: 'main' });
    expect(apply.params.cwd).toMatch(/^~\/lares-worktrees\/lares-/); // repo not on target -> worktree path
    const start = calls.find((c: any) => c.method === 'agents.start');
    expect(start.params.prompt).toContain('build');
    expect(start.params.prompt).toContain('line 60');
    // a moved thread cannot be moved again
    expect((await post(`/v1/fleet/threads/${src}/move`, { target_machine_ref: sshRef })).status).toBe(409);
    // the agent.removed event from the source must not revive/stop the moved thread
    await hub.testRt('mach_local')!.link!.request('test.emit', { event: 'agent.removed', data: { terminal_id: d.body.thread.terminal_id } });
    await Bun.sleep(100);
    expect((await get('/v1/fleet/threads')).threads.find((t: any) => t.thread_ref === src).status).toBe('moved');
  });

  test('version mismatch: drain times out (busy) -> drain_timeout; force update replaces the binary', async () => {
    process.env.LARES_NODE_VERSION = '0.2.0';
    expect((await post(`/v1/fleet/machines/${sshRef}/update`, { force: true })).body.error.code).toBe('not_drain_timeout');
    const r = await post(`/v1/fleet/machines/${sshRef}/update`, {});
    expect(r.body.machine.state).toBe('drain_timeout');
    expect(r.body.machine.state_reason).toBe('busy_agents=1');
    sb.setNodeVersion('0.2.0');
    const f = await post(`/v1/fleet/machines/${sshRef}/update`, { force: true });
    expect(f.status).toBe(200);
    await waitFor(() => { const m = hub.machines('alice').find((x) => x.machine_ref === sshRef)!; return m.state === 'connected' && m.node_version === '0.2.0'; }, 15000, 'updated');
    expect(existsSync(join(sb.home, '.local/share/lares-node/bin/lares-node-0.2.0'))).toBe(true);
    expect((await call('/v1/fleet/machines/mach_local/update', { method: 'POST', body: '{}' })).status).toBe(409);
  });

  test('ssh down: machine goes offline; delete removes machine and its threads', async () => {
    sb.setSshDown(true);
    await hub.testRt(sshRef)!.link!.request('test.exit').catch(() => undefined);
    await waitFor(() => hub.machines('alice').find((x) => x.machine_ref === sshRef)?.state === 'offline', 8000, 'offline');
    sb.setSshDown(false);
    const r = await call(`/v1/fleet/machines/${sshRef}`, { method: 'DELETE' });
    expect(r.status).toBe(200);
    expect(hub.machines('alice').map((m) => m.machine_ref)).toEqual(['mach_local']);
    expect(readFileSync(join(sb.fleet, 'known_hosts'), 'utf8')).not.toContain('[fakehost]:22');
    expect((await get('/v1/fleet/threads')).threads.some((t: any) => t.machine_ref === sshRef)).toBe(false);
  });
});
