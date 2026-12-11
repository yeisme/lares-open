import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    await fn?.();
  }
});

function setupMockTerminalHub(attachResult: Record<string, unknown>, ptyPassthrough = true) {
  const control = new ControlPlane(undefined, new FakeHermesAdapter());
  const hub = fleetFor(control);
  const calls: Array<{ method: string; params: any }> = [];
  const rt = (hub as any).makeRt(
    {
      machine_ref: 'mach_local',
      label: '本机',
      kind: 'desktop',
      is_local: true,
      is_hub: true,
      executor: 'native',
      runtimes: ['pi'],
      state: 'connected',
    },
    'yeisme',
  );
  rt.link = {
    state: 'connected',
    request: async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === 'terminal.attach') return attachResult;
      if (method === 'terminal.detach') return {};
      return {};
    },
    start() {},
    stop: async () => {},
  } as any;
  (hub as any).rts.set('mach_local', rt);
  const thr = hub.applyAgent(rt, {
    terminal_id: 'term_ws_dedup',
    agent: 'pi',
    status: 'working',
    cwd: '/tmp/lares-demo',
    title: 'WS 去重测试',
    pty_passthrough: ptyPassthrough,
    updated_at: new Date().toISOString(),
  });
  return { control, thr, calls };
}

describe('fleet terminal WebSocket raw/history deduplication', () => {
  test('raw session with initial_b64 does NOT also emit history', async () => {
    const { control, thr } = setupMockTerminalHub({
      stream_id: 'st_raw_dedup',
      mode: 'raw',
      resize_supported: true,
      initial_b64: Buffer.from('\u001b[?1049hRAW_SNAPSHOT').toString('base64'),
      history: 'duplicate history text that must not be sent',
    });
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${thr.thread_ref}/stream?user_ref=yeisme&mode=raw&cols=120&rows=36`);
    cleanups.push(() => ws.close());

    const msgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws raw timeout')), 5000);
      ws.onmessage = (ev) => {
        msgs.push(JSON.parse(String(ev.data)));
        if (msgs.some((m) => m.type === 'data' && m.initial === true)) {
          // Wait briefly to confirm no trailing history frame arrives
          setTimeout(() => {
            clearTimeout(timer);
            resolve();
          }, 80);
        }
      };
      ws.onerror = () => reject(new Error('ws error'));
    });

    expect(msgs.some((m) => m.type === 'state' && m.stream_mode === 'raw')).toBe(true);
    expect(msgs.some((m) => m.type === 'data' && m.initial === true)).toBe(true);
    expect(msgs.some((m) => m.type === 'history')).toBe(false);
  });

  test('raster session still emits history when present', async () => {
    const { control, thr } = setupMockTerminalHub(
      {
        stream_id: 'st_raster_hist',
        mode: 'raster',
        resize_supported: false,
        history: 'raster line 1\nraster line 2',
      },
      false,
    );
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${thr.thread_ref}/stream?user_ref=yeisme&mode=raster`);
    cleanups.push(() => ws.close());

    const msgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws raster timeout')), 5000);
      ws.onmessage = (ev) => {
        msgs.push(JSON.parse(String(ev.data)));
        if (msgs.some((m) => m.type === 'history')) {
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = () => reject(new Error('ws error'));
    });

    expect(msgs.some((m) => m.type === 'state' && m.stream_mode === 'raster')).toBe(true);
    expect(msgs.some((m) => m.type === 'history' && m.text === 'raster line 1\nraster line 2')).toBe(true);
  });

  test('raw session without initial_b64 still emits history fallback', async () => {
    const { control, thr } = setupMockTerminalHub({
      stream_id: 'st_raw_no_init',
      mode: 'raw',
      resize_supported: true,
      history: 'fallback history',
    });
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${thr.thread_ref}/stream?user_ref=yeisme&mode=raw`);
    cleanups.push(() => ws.close());

    const msgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws raw fallback timeout')), 5000);
      ws.onmessage = (ev) => {
        msgs.push(JSON.parse(String(ev.data)));
        if (msgs.some((m) => m.type === 'history')) {
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = () => reject(new Error('ws error'));
    });

    expect(msgs.some((m) => m.type === 'history' && m.text === 'fallback history')).toBe(true);
  });
});
