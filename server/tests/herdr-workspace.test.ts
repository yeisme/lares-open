import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer, FakeHermesAdapter, herdrWorkspacePaneRef } from '../src/core.js';
import { resolveHerdrSocketPath } from '../src/runtime/herdr-core.js';
import {
  HerdrWorkspaceClient,
  resolveHerdrWorkspaceSocket,
  type HerdrWorkspaceAgent,
} from '../src/runtime/herdr-workspace.js';
import { fleetOriginAllowed } from '../src/fleet/guard.js';

// 假的 herdr server：一行一条 {id, method, params}，按方法回固定结果，并记录收到的调用
const dir = mkdtempSync(join(tmpdir(), 'lares-herdr-ws-'));
const sockPath = join(dir, 'herdr.sock');
const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
const agents: HerdrWorkspaceAgent[] = [
  { pane_id: 'wA:p1', terminal_id: 't1', workspace_id: 'wA', agent: 'pi', display_agent: 'pi', agent_status: 'working', terminal_title_stripped: 'pi · lares', cwd: '/home/u/lares' },
  { pane_id: 'wB:p2', terminal_id: 't2', workspace_id: 'wB', agent_status: 'idle', cwd: '/home/u/other' },
];
let server: Server;

beforeAll(async () => {
  server = createNetServer((sock) => {
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const msg = JSON.parse(buf.slice(0, nl)) as { id: string; method: string; params: Record<string, unknown> };
      calls.push({ method: msg.method, params: msg.params });
      const result: Record<string, unknown> =
        msg.method === 'ping' ? { version: '0.9.5', protocol: 22 }
        : msg.method === 'agent.list' ? { agents }
        : msg.method === 'workspace.list' ? { workspaces: [{ workspace_id: 'wA', label: '1 lares', number: 1 }, { workspace_id: 'wB', label: '2 other', number: 2 }] }
        : msg.method === 'pane.read' ? { read: { text: 'line one\nline two\n$ ', truncated: false } }
        : {};
      sock.write(`${JSON.stringify({ id: msg.id, result })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ['PA_HERDR_WORKSPACE_SOCKET', 'HERDR_SOCKET_PATH', 'PA_HERDR_CORE_SOCKET', 'HERDR_SOCKET', 'HERDR_PROTOCOL', 'XDG_RUNTIME_DIR', 'LARES_FLEET_ALLOWED_ORIGINS']) {
    if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
  }
});

describe('herdr socket resolution', () => {
  test('hc client ignores the pane-inherited workspace socket unless HERDR_PROTOCOL=legacy', () => {
    const runtime = mkdtempSync(join(tmpdir(), 'lares-xdg-'));
    process.env.XDG_RUNTIME_DIR = runtime;
    process.env.HERDR_SOCKET_PATH = sockPath;
    delete process.env.PA_HERDR_CORE_SOCKET;
    delete process.env.HERDR_SOCKET;
    mkdirSync(join(runtime, 'herdr-core'));
    writeFileSync(join(runtime, 'herdr-core', 'default.sock'), '');
    expect(resolveHerdrSocketPath()).toBe(join(runtime, 'herdr-core', 'default.sock'));
    process.env.HERDR_PROTOCOL = 'legacy';
    expect(resolveHerdrSocketPath()).toBe(sockPath);
    process.env.PA_HERDR_CORE_SOCKET = '/explicit/hc.sock';
    expect(resolveHerdrSocketPath()).toBe('/explicit/hc.sock');
    rmSync(runtime, { recursive: true, force: true });
  });

  test('workspace client prefers explicit, then the inherited socket when it exists', () => {
    process.env.PA_HERDR_WORKSPACE_SOCKET = '/explicit/ws.sock';
    expect(resolveHerdrWorkspaceSocket()).toBe('/explicit/ws.sock');
    delete process.env.PA_HERDR_WORKSPACE_SOCKET;
    process.env.HERDR_SOCKET_PATH = sockPath;
    expect(resolveHerdrWorkspaceSocket()).toBe(sockPath);
  });

});

describe('herdr workspace client', () => {
  test('speaks the string-id line protocol and rejects keys outside the allowlist', async () => {
    const client = new HerdrWorkspaceClient(sockPath);
    expect(await client.ping()).toEqual({ version: '0.9.5', protocol: 22 });
    expect((await client.listAgents()).length).toBe(2);
    expect((await client.readPane('wA:p1', 10)).text).toContain('line two');
    expect(calls.at(-1)).toEqual({ method: 'pane.read', params: { pane_id: 'wA:p1', source: 'recent', lines: 10 } });
    await client.sendKeys('wA:p1', ['ctrl+c']);
    expect(calls.at(-1)).toEqual({ method: 'pane.send_keys', params: { pane_id: 'wA:p1', keys: ['ctrl+c'] } });
    await expect(client.sendKeys('wA:p1', ['ctrl+d'])).rejects.toThrow(/key_not_allowed/);
  });

  test('unreachable socket reports an error instead of hanging', async () => {
    await expect(new HerdrWorkspaceClient(join(dir, 'missing.sock'), 500).ping()).rejects.toThrow();
  });
});

describe('herdr workspace projection', () => {
  test('projection updates panes, updates in place and drops vanished panes; disconnect is marked not deleted', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    control.replaceHerdrWorkspacePanes('yeisme', agents, [{ workspace_id: 'wA', label: '1 lares' }, { workspace_id: 'wB', label: '2 other' }]);
    const pane = control.store.herdrPanes.get(herdrWorkspacePaneRef('wA:p1'))!;
    expect(pane).toMatchObject({ owner_ref: 'yeisme', workspace_ref: 'herdr:wA', agent_ref: 'pi', state: 'working' });
    expect(pane.labels).toMatchObject({ 'herdr.pane_id': 'wA:p1', 'herdr.workspace': 'lares', cwd: '/home/u/lares' });
    expect(control.store.herdrPanes.get(herdrWorkspacePaneRef('wB:p2'))).toMatchObject({ agent_ref: 'shell', state: 'idle' });

    control.replaceHerdrWorkspacePanes('yeisme', [agents[0]!], []);
    expect(control.store.herdrPanes.has(herdrWorkspacePaneRef('wB:p2'))).toBe(false);

    control.markHerdrWorkspaceDisconnected('yeisme', 'socket gone');
    expect(control.store.herdrPanes.get(herdrWorkspacePaneRef('wA:p1'))).toMatchObject({ state: 'disconnected', observability_state: 'observability_disconnected' });
    control.dispose();
  });

  test('screen and keys hit the real herdr pane', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    control.replaceHerdrWorkspacePanes('yeisme', agents, []);
    control.herdrWorkspace = { client: new HerdrWorkspaceClient(sockPath), status: () => ({ connected: true, attempt: 0 }) };
    const srv = createServer(control, 0, '127.0.0.1');
    try {
      const ref = herdrWorkspacePaneRef('wA:p1');
      const screen = await (await fetch(`http://127.0.0.1:${srv.port}/v1/herdr/panes/${ref}/screen`, { headers: { 'x-user-ref': 'yeisme' } })).json() as { lines: string[] };
      expect(screen.lines).toContain('line two');

      const send = (key: string) => fetch(`http://127.0.0.1:${srv.port}/v1/herdr/panes/${ref}/keys`, {
        method: 'POST',
        headers: { 'x-user-ref': 'yeisme', 'content-type': 'application/json', 'idempotency-key': `k-${key}` },
        body: JSON.stringify({ key }),
      });
      const ok = await send('ctrl_c');
      expect(ok.status).toBe(200);
      expect(calls.at(-1)).toEqual({ method: 'pane.send_keys', params: { pane_id: 'wA:p1', keys: ['ctrl+c'] } });
      expect((await send('ctrl_d')).status).toBe(400);
    } finally {
      srv.stop(true);
      control.dispose();
    }
  });
});

describe('fleet origin allowlist', () => {
  test('entries are normalised to URL.origin', () => {
    process.env.LARES_FLEET_ALLOWED_ORIGINS = ' http://192.0.2.10:4238/ , not a url, HTTP://Preview.Example';
    const req = (origin: string) => new Request('http://127.0.0.1:28878/v1/fleet', { headers: { host: '127.0.0.1:28878', origin } });
    expect(fleetOriginAllowed(req('http://192.0.2.10:4238'))).toBe(true);
    expect(fleetOriginAllowed(req('http://preview.example'))).toBe(true);
    expect(fleetOriginAllowed(req('http://192.0.2.11:4238'))).toBe(false);
  });

  test('forwarded host from the dev proxy counts as same-host', () => {
    const r = new Request('http://127.0.0.1:28878/v1/fleet', { headers: { host: '127.0.0.1:28878', origin: 'http://192.0.2.10:4238', 'x-forwarded-host': '192.0.2.10:4238' } });
    expect(fleetOriginAllowed(r)).toBe(true);
  });
});
