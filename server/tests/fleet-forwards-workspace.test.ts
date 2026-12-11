import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ControlPlane, createServer } from '../src/core.js';
import { authStore } from '../src/auth/store.js';
import { fleetFor } from '../src/fleet/service.js';
import { callFleetTool } from '../src/fleet/mcp-tools.js';
import { executeCliArgs } from '../src/cli.js';

const FAKE_NODE = resolve(import.meta.dir, 'helpers/fake-lares-node.ts');
const saved = { ...process.env };
const temps: string[] = [];

afterEach(async () => {
  for (const k of ['LARES_NODE_BIN', 'LARES_FLEET_DIR', 'LARES_FLEET_ENABLED', 'PA_AUTH_MODE', 'LARES_FLEET_FORWARD_ALLOW_HOSTS']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  authStore.reset();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function fakeNodeBin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lares-fw-'));
  temps.push(dir);
  process.env.LARES_FLEET_DIR = join(dir, 'fleet');
  const bin = join(dir, 'fake-node');
  writeFileSync(bin, `#!/usr/bin/env bash\nexec bun run ${JSON.stringify(FAKE_NODE)}\n`, { mode: 0o755 });
  return bin;
}

async function waitLocalConnected(hub: ReturnType<typeof fleetFor>, owner: string) {
  for (let i = 0; i < 60; i++) {
    if (hub.machines(owner).some((m) => m.machine_ref === 'mach_local' && m.state === 'connected')) return;
    await Bun.sleep(25);
  }
  throw new Error('local node did not connect');
}

describe('Fleet workspace fs, ports & dual-mode port forwarding', () => {
  test('fs list/search/read, sensitive file block, git diff, ports list, MCP & CLI', async () => {
    process.env.LARES_NODE_BIN = fakeNodeBin();
    process.env.PA_AUTH_MODE = 'dev_owner';
    const control = new ControlPlane();
    const server = createServer(control, 0);
    const hub = fleetFor(control);
    await hub.start('alice');
    await waitLocalConnected(hub, 'alice');

    const h = { 'x-user-ref': 'alice' };
    try {
      const rootsRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/fs/roots?thread_cwd=/work/fake`, { headers: h });
      expect(rootsRes.status).toBe(200);
      const roots = (await rootsRes.json()) as { roots: { root: string }[] };
      expect(roots.roots[0]!.root).toBe('/work/fake');

      const listRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/fs/list?root=/work/fake`, { headers: h });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { entries: { rel_path: string }[] };
      expect(listed.entries.some((e) => e.rel_path === 'README.md')).toBe(true);

      const searchRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/fs/search?root=/work/fake&q=app`, { headers: h });
      expect(searchRes.status).toBe(200);
      const searched = (await searchRes.json()) as { entries: { rel_path: string }[] };
      expect(searched.entries.some((e) => e.rel_path === 'src/app.ts')).toBe(true);

      const readRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/fs/read?root=/work/fake&path=src/app.ts`, { headers: h });
      expect(readRes.status).toBe(200);
      const readBody = (await readRes.json()) as { file: { content: string } };
      expect(readBody.file.content).toContain('greet');

      // Sensitive file is blocked
      const sensRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/fs/read?root=/work/fake&path=.env`, { headers: h });
      expect(sensRes.status).toBe(403);

      const diffRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/git/diff?cwd=/work/fake`, { headers: h });
      expect(diffRes.status).toBe(200);
      const diffBody = (await diffRes.json()) as { diff: { files: { path: string }[]; patch: string } };
      expect(diffBody.diff.files[0]!.path).toBe('src/app.ts');

      const portsRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/machines/mach_local/ports`, { headers: h });
      expect(portsRes.status).toBe(200);
      const portsBody = (await portsRes.json()) as { ports: { port: number }[] };
      expect(portsBody.ports[0]!.port).toBe(5173);

      // MCP + CLI wrappers
      const mcpPorts = (await callFleetTool(control, 'alice', 'lares_fleet_ports', { machine_ref: 'mach_local' })) as { ports: { port: number }[] };
      expect(mcpPorts.ports[0]!.port).toBe(5173);

      const cliRes = await executeCliArgs(['fleet', 'forwards', 'list', '--json'], control, 'alice');
      expect(cliRes.exitCode).toBe(0);
    } finally {
      await hub.stop();
      server.stop();
    }
  });

  test('Mode A preview_origin, Mode B path_proxy (strips Hub cookies), Mode C /tcp WS & SSRF guard', async () => {
    process.env.LARES_NODE_BIN = fakeNodeBin();
    process.env.PA_AUTH_MODE = 'session';
    authStore.reset();
    const boot = authStore.bootstrap('alice', 'desktop-1');
    const owner = boot.owner_ref;
    const token = boot.token;

    // Upstream target HTTP + WebSocket service on ephemeral loopback port
    let seenCookieHeader: string | null = null;
    let seenAuthHeader: string | null = null;
    const upstream = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      websocket: {
        message(ws, msg) { ws.send(`UPSTREAM:${String(msg)}`); },
      },
      fetch(req, srv) {
        if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
          srv.upgrade(req);
          return undefined as unknown as Response;
        }
        seenCookieHeader = req.headers.get('cookie');
        seenAuthHeader = req.headers.get('authorization');
        const u = new URL(req.url);
        return new Response(`ok:${u.pathname}${u.search}`, { status: 200, headers: { 'content-type': 'text/plain' } });
      },
    });

    const control = new ControlPlane();
    const server = createServer(control, 0);
    const hub = fleetFor(control);
    await hub.start(owner);
    await waitLocalConnected(hub, owner);

    const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    try {
      // SSRF: non-loopback target rejected
      const badRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards`, {
        method: 'POST',
        headers: { ...authHeaders, 'idempotency-key': 'fwd_bad' },
        body: JSON.stringify({ machine_ref: 'mach_local', remote_host: '169.254.169.254', remote_port: 80 }),
      });
      expect(badRes.status).toBe(403);

      // Create Mode A preview_origin forward
      const createRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards`, {
        method: 'POST',
        headers: { ...authHeaders, 'idempotency-key': 'fwd_1' },
        body: JSON.stringify({ machine_ref: 'mach_local', remote_port: upstream.port, label: 'Vite Preview', exposure: 'preview_origin' }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { forward: { forward_ref: string; preview_port: number; preview_url: string } };
      expect(created.forward.preview_port).toBeGreaterThan(0);

      // Issue ticket
      const tkRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards/${created.forward.forward_ref}/ticket`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(tkRes.status).toBe(201);
      const tk = (await tkRes.json()) as { preview_origin_url: string; path_proxy_url: string; tcp_ws_url: string; ticket: string };

      // Mode A: ticket exchanges for lares_preview_auth cookie, then GET /assets/app.js succeeds without Hub session cookie
      expect(tk.preview_origin_url).toContain(`:${created.forward.preview_port}/?__lares_preview_ticket=`);
      const exRes = await fetch(`http://127.0.0.1:${created.forward.preview_port}/?__lares_preview_ticket=${encodeURIComponent(tk.ticket)}`, { redirect: 'manual' });
      expect(exRes.status).toBe(302);
      const setCookie = exRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('lares_preview_auth=');
      const previewCookie = setCookie.split(';')[0]!;

      const assetRes = await fetch(`http://127.0.0.1:${created.forward.preview_port}/assets/app.js?v=1`, { headers: { cookie: previewCookie } });
      expect(assetRes.status).toBe(200);
      expect(await assetRes.text()).toBe('ok:/assets/app.js?v=1');
      expect(seenCookieHeader).toBeNull();
      expect(seenAuthHeader).toBeNull();

      // Mode A WebSocket over preview origin
      const wsReply = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`${created.forward.preview_url.replace('http:', 'ws:')}/hmr`, {
          headers: { cookie: previewCookie },
        } as any);
        const timer = setTimeout(() => reject(new Error('preview ws timeout')), 4000);
        ws.onmessage = (ev) => {
          clearTimeout(timer);
          ws.close();
          resolve(String(ev.data));
        };
        ws.onopen = () => ws.send('hello-hmr');
        ws.onerror = () => reject(new Error('preview ws error'));
      });
      expect(wsReply).toBe('UPSTREAM:hello-hmr');

      // Mode B path_proxy: strips Hub pa_session cookie & Authorization header
      seenCookieHeader = 'untouched';
      seenAuthHeader = 'untouched';
      const pathRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards/${created.forward.forward_ref}/proxy/hello?x=2`, {
        headers: { authorization: `Bearer ${token}`, cookie: 'pa_session=secret_hub_cookie; app_pref=1' },
      });
      expect(pathRes.status).toBe(200);
      expect(await pathRes.text()).toBe('ok:/hello?x=2');
      expect(seenCookieHeader).toBe('app_pref=1');
      expect(seenAuthHeader).toBeNull();

      // Mode C raw /tcp WS using a fresh single-use ticket
      const tk2Res = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards/${created.forward.forward_ref}/ticket`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      const tk2 = (await tk2Res.json()) as { tcp_ws_url: string };
      const rawTcpHttp = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(tk2.tcp_ws_url);
        ws.binaryType = 'arraybuffer';
        let out = '';
        const timer = setTimeout(() => reject(new Error('tcp ws timeout')), 4000);
        ws.onopen = () => ws.send('GET /raw-tcp HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
        ws.onmessage = (ev) => {
          out += Buffer.from(ev.data as ArrayBuffer).toString('utf8');
          if (out.includes('ok:/raw-tcp')) {
            clearTimeout(timer);
            ws.close();
            resolve(out);
          }
        };
        ws.onerror = () => reject(new Error('tcp ws error'));
      });
      expect(rawTcpHttp).toContain('ok:/raw-tcp');

      // Device lock blocks forward creation (423)
      control.store.deviceLocked.set(owner, true);
      const lockedRes = await fetch(`http://127.0.0.1:${server.port}/v1/fleet/forwards`, {
        method: 'POST',
        headers: { ...authHeaders, 'idempotency-key': 'fwd_locked' },
        body: JSON.stringify({ machine_ref: 'mach_local', remote_port: upstream.port }),
      });
      expect(lockedRes.status).toBe(423);
    } finally {
      await hub.stop();
      server.stop();
      upstream.stop(true);
    }
  });
});
