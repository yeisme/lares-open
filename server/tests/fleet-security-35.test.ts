import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { authStore } from '../src/auth/store.js';
import { requestToken } from '../src/http/auth.js';
import { fleetFor } from '../src/fleet/service.js';
import { pruneFleetIdempotency } from '../src/fleet/routes.js';
import { SshManager } from '../src/fleet/ssh-manager.js';
import { issueTerminalTicket, redeemTerminalTicket } from '../src/fleet/ticket.js';

describe('Fleet 3.5 security hardening', () => {
  test('terminal ticket is single-use, thread-bound, TTL-enforced, and access_token query is rejected on /stream', () => {
    // access_token query no longer accepted for terminal stream
    expect(requestToken(new Request('http://localhost/v1/fleet/terminals/thr_a/stream?access_token=pat_secret'))).toBeUndefined();

    const issued = issueTerminalTicket('alice', 'thr_1', 10_000);
    expect(issued.schema).toBe('lares.fleet.terminal_ticket.v1');

    // Wrong thread rejects and consumes the ticket
    expect(redeemTerminalTicket(new URL(`http://localhost/v1/fleet/terminals/thr_2/stream?ticket=${issued.ticket}`), 11_000)).toBeUndefined();
    expect(redeemTerminalTicket(new URL(`http://localhost/v1/fleet/terminals/thr_1/stream?ticket=${issued.ticket}`), 11_000)).toBeUndefined();

    // Valid thread succeeds once, second attempt fails
    const issued2 = issueTerminalTicket('alice', 'thr_1', 10_000);
    expect(redeemTerminalTicket(new URL(`http://localhost/v1/fleet/terminals/thr_1/stream?ticket=${issued2.ticket}`), 11_000)).toBe('alice');
    expect(redeemTerminalTicket(new URL(`http://localhost/v1/fleet/terminals/thr_1/stream?ticket=${issued2.ticket}`), 11_000)).toBeUndefined();

    // Expired ticket fails
    const issued3 = issueTerminalTicket('alice', 'thr_1', 10_000);
    expect(redeemTerminalTicket(new URL(`http://localhost/v1/fleet/terminals/thr_1/stream?ticket=${issued3.ticket}`), 100_000)).toBeUndefined();
  });

  test('session mode WS upgrades with POST /ticket and rejects URL access_token', async () => {
    const prevAuthMode = process.env.PA_AUTH_MODE;
    const prevEnabled = process.env.LARES_FLEET_ENABLED;
    process.env.PA_AUTH_MODE = 'session';
    process.env.LARES_FLEET_ENABLED = 'true';
    authStore.reset();
    const { token } = authStore.bootstrap('alice', 'test-browser');

    const cp = new ControlPlane(undefined, new FakeHermesAdapter());
    const hub = fleetFor(cp);
    // Inject a fixture machine + thread for terminal WS test
    (hub as any).seedFixture();
    const firstThread = hub.threadList('alice')[0]!;
    // Attach fake link for terminal.attach
    const rt = (hub as any).rts.get(firstThread.machine_ref);
    rt.link = {
      state: 'connected', // hub.node() refuses links that are not connected
      request: async (method: string) => {
        if (method === 'terminal.attach') {
          setTimeout(() => {
            (hub as any).onNodeEvent(rt, 'terminal.frame', { stream_id: 's_ticket_1', seq: 1, text: 'HELLO-TICKET' });
          }, 20);
          return { stream_id: 's_ticket_1' };
        }
        return {};
      },
      on: () => () => undefined,
    };

    const srv = createServer(cp, 0, '127.0.0.1');
    try {
      // 1. URL access_token is rejected (401)
      const noTicketRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/terminals/${firstThread.thread_ref}/stream?access_token=${encodeURIComponent(token)}`);
      expect(noTicketRes.status).toBe(401);

      // 2. Mint ticket via authenticated POST /ticket
      const tkRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/terminals/${firstThread.thread_ref}/ticket`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, origin: `http://127.0.0.1:${srv.port}` },
      });
      expect(tkRes.status).toBe(201);
      const { ticket } = (await tkRes.json()) as { ticket: string };
      expect(ticket).toMatch(/^ftk_/);

      // 3. Connect WS with ticket (no Authorization header / no Cookie) -> succeeds and receives initial frame
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${firstThread.thread_ref}/stream?ticket=${encodeURIComponent(ticket)}`);
      const frames: string[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS timeout')), 3000);
        ws.onmessage = (ev) => {
          const msg = JSON.parse(String(ev.data)) as { type?: string; text?: string };
          if (msg.type === 'frame' && msg.text) {
            frames.push(msg.text);
            clearTimeout(timer);
            resolve();
          }
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(new Error('WS error'));
        };
      });
      ws.close();
      expect(frames[0]).toBe('HELLO-TICKET');
    } finally {
      srv.stop(true);
      authStore.reset();
      if (prevAuthMode === undefined) delete process.env.PA_AUTH_MODE;
      else process.env.PA_AUTH_MODE = prevAuthMode;
      if (prevEnabled === undefined) delete process.env.LARES_FLEET_ENABLED;
      else process.env.LARES_FLEET_ENABLED = prevEnabled;
    }
  });

  test('SshManager.install enforces pinned .sha256 sidecar on auto-update and blocks mismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-fleet-pin-'));
    const distDir = join(dir, 'dist');
    const fleetDir = join(dir, 'fleet');
    const prevDist = process.env.LARES_NODE_DIST;
    const prevFleet = process.env.LARES_FLEET_DIR;
    const prevVer = process.env.LARES_NODE_VERSION;
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(distDir, { recursive: true });
      writeFileSync(join(distDir, 'VERSION'), '0.9.9\n');
      writeFileSync(join(distDir, 'lares-node-linux-amd64'), 'binary-payload');
      process.env.LARES_NODE_DIST = distDir;
      process.env.LARES_FLEET_DIR = fleetDir;
      process.env.LARES_NODE_VERSION = '0.9.9';

      const mgr = new SshManager(fleetDir, async (argv) => {
        if (argv.includes('uname')) return { code: 0, stdout: 'Linux x86_64\n', stderr: '' };
        return { code: 0, stdout: '', stderr: '' };
      });

      // Missing sidecar with requirePinned=true -> digest_unpinned
      await expect(mgr.install('fakehost', () => undefined, { requirePinned: true })).rejects.toThrow(/digest_unpinned|no \.sha256/);

      // Bad sidecar -> checksum_mismatch
      writeFileSync(join(distDir, 'lares-node-linux-amd64.sha256'), 'deadbeef  lares-node-linux-amd64\n');
      await expect(mgr.install('fakehost', () => undefined, { requirePinned: true })).rejects.toThrow(/does not match/);
    } finally {
      if (prevDist === undefined) delete process.env.LARES_NODE_DIST;
      else process.env.LARES_NODE_DIST = prevDist;
      if (prevFleet === undefined) delete process.env.LARES_FLEET_DIR;
      else process.env.LARES_FLEET_DIR = prevFleet;
      if (prevVer === undefined) delete process.env.LARES_NODE_VERSION;
      else process.env.LARES_NODE_VERSION = prevVer;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('pruneFleetIdempotency expires only stale fleet keys and keeps non-fleet keys', () => {
    const store = new Map<string, { digest: string; result: unknown }>([
      ['alice:fleet:probe:old', { digest: 'd1', result: { status: 200, body: {}, at: 1000 } }],
      ['alice:fleet:probe:fresh', { digest: 'd2', result: { status: 200, body: {}, at: 100_000_000 } }],
      ['alice:todo:keep', { digest: 'd3', result: 'todo_1' }],
    ]);
    const removed = pruneFleetIdempotency(store, 100_000_000);
    expect(removed).toBe(1);
    expect(store.has('alice:fleet:probe:old')).toBe(false);
    expect(store.has('alice:fleet:probe:fresh')).toBe(true);
    expect(store.has('alice:todo:keep')).toBe(true);
  });
});
