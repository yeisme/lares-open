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

describe('fleet terminal v2: history, resize, to-todo & capture-artifact', () => {
  function setupHubWithMockNode(secretLine = 'sk-proj-secret1234567890') {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const hub = fleetFor(control);
    const calls: Array<{ method: string; params: any }> = [];
    const rt = (hub as any).makeRt({
      machine_ref: 'mach_local',
      label: '本机',
      kind: 'desktop',
      is_local: true,
      is_hub: true,
      executor: 'native',
      runtimes: ['pi'],
      state: 'connected',
    }, 'yeisme');
    rt.link = {
      state: 'connected',
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === 'terminal.attach') return { stream_id: 'st_99', history: 'line1\nline2' };
        if (method === 'terminal.resize') return { resized: true };
        if (method === 'agents.read') return { text: `output ok\ntoken=${secretLine}` };
        return {};
      },
      start() {},
      stop: async () => {},
    } as any;
    (hub as any).rts.set('mach_local', rt);
    const thr = hub.applyAgent(rt, {
      terminal_id: 'term_v2',
      agent: 'pi',
      status: 'working',
      cwd: '/tmp/lares-demo',
      title: '终端升级测试',
      updated_at: new Date().toISOString(),
    });
    return { control, hub, thr, calls };
  }

  test('WS emits state + history and forwards resize to lares-node', async () => {
    const { control, thr, calls } = setupHubWithMockNode();
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${thr.thread_ref}/stream?user_ref=yeisme`);
    cleanups.push(() => ws.close());

    const msgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws timeout')), 5000);
      ws.onmessage = (ev) => {
        msgs.push(JSON.parse(String(ev.data)));
        if (msgs.some((m) => m.type === 'history')) {
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = () => reject(new Error('ws error'));
    });

    expect(msgs.some((m) => m.type === 'state' && m.status === 'running')).toBe(true);
    expect(msgs.some((m) => m.type === 'history' && m.text === 'line1\nline2')).toBe(true);

    ws.send(JSON.stringify({ type: 'resize', cols: 132, rows: 42 }));
    await new Promise((r) => setTimeout(r, 80));
    expect(calls.some((c) => c.method === 'terminal.resize' && c.params.cols === 132 && c.params.rows === 42)).toBe(true);
  });

  test('to-todo & capture-artifact create linked task and redacted private artifact', async () => {
    const { control, thr } = setupHubWithMockNode('sk-secret-token-abcdef1234');
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());
    const h = { 'x-user-ref': 'yeisme', 'content-type': 'application/json' };

    const todoRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/threads/${thr.thread_ref}/to-todo`, {
      method: 'POST',
      headers: { ...h, 'idempotency-key': 'to-todo-1' },
      body: JSON.stringify({}),
    });
    expect(todoRes.status).toBe(200);
    const todoJson = (await todoRes.json()) as { todo: { todo_ref: string; props?: { thread_ref?: string } } };
    expect(todoJson.todo.props?.thread_ref).toBe(thr.thread_ref);

    const capRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/threads/${thr.thread_ref}/capture-artifact`, {
      method: 'POST',
      headers: { ...h, 'idempotency-key': 'cap-1' },
      body: JSON.stringify({ todo_ref: todoJson.todo.todo_ref }),
    });
    expect(capRes.status).toBe(200);
    const capJson = (await capRes.json()) as { artifact: { artifact_ref: string; sensitivity: string; thread_ref: string; todo_ref: string } };
    expect(capJson.artifact.sensitivity).toBe('private');
    expect(capJson.artifact.thread_ref).toBe(thr.thread_ref);
    expect(capJson.artifact.todo_ref).toBe(todoJson.todo.todo_ref);

    const contentRes = await fetch(`http://127.0.0.1:${srv.port}/v1/artifacts/${capJson.artifact.artifact_ref}/content`, {
      headers: { 'x-user-ref': 'yeisme' },
    });
    const contentText = await contentRes.text();
    expect(contentText).toContain('[redacted]');
    expect(contentText).not.toContain('sk-secret-token-abcdef1234');
  });

  test('transcript endpoint reads sessionlog with redaction, never exposes host session_path, and fails closed without session', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const hub = fleetFor(control);
    const rt = (hub as any).makeRt({
      machine_ref: 'mach_local',
      label: '本机',
      kind: 'desktop',
      is_local: true,
      is_hub: true,
      executor: 'herdr',
      runtimes: ['pi'],
      state: 'connected',
    }, 'yeisme');
    const calls: Array<{ method: string; params: any }> = [];
    rt.link = {
      state: 'connected',
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === 'transcript.read') {
          return {
            runtime: 'pi',
            session_id: 'sess_pi_1',
            model: 'auto',
            cursor: 256,
            items: [
              { id: 'u1', seq: 1, kind: 'user', role: 'user', text: 'check token sk-proj-secret1234567890' },
              { id: 'r1', seq: 2, kind: 'tool_result', role: 'tool', tool_name: 'edit', diff_path: 'a.ts', diff_text: '- old\n+ new' },
            ],
          };
        }
        return {};
      },
      start() {},
      stop: async () => {},
    } as any;
    (hub as any).rts.set('mach_local', rt);

    const withSession = hub.applyAgent(rt, {
      terminal_id: 'term_pi',
      agent: 'pi',
      status: 'working',
      cwd: '/tmp/lares-demo',
      title: 'Pi 会话',
      session_path: '/Users/alice/.pi/agent/sessions/demo.jsonl',
      session_kind: 'path',
      updated_at: new Date().toISOString(),
    });
    const noSession = hub.applyAgent(rt, {
      terminal_id: 'term_sh',
      agent: 'pi',
      status: 'idle',
      cwd: '/tmp/lares-demo',
      title: '普通终端',
      updated_at: new Date().toISOString(),
    });

    // Public thread projection carries has_transcript boolean only, never raw host session_path.
    expect(withSession.has_transcript).toBe(true);
    expect(JSON.stringify(withSession)).not.toContain('/Users/alice/.pi');
    expect(noSession.has_transcript).toBeUndefined();

    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());
    const h = { 'x-user-ref': 'yeisme' };

    const okRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/threads/${withSession.thread_ref}/transcript?limit=50`, { headers: h });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { runtime: string; items: Array<{ text?: string; diff_text?: string }> };
    expect(okJson.runtime).toBe('pi');
    expect(okJson.items).toHaveLength(2);
    expect(okJson.items[0]?.text).toContain('[redacted]');
    expect(okJson.items[0]?.text).not.toContain('sk-proj-secret1234567890');
    expect(okJson.items[1]?.diff_text).toBe('- old\n+ new');
    expect(calls.some((c) => c.method === 'transcript.read' && c.params.session_path === '/Users/alice/.pi/agent/sessions/demo.jsonl')).toBe(true);

    // Fail-closed 404 when thread has no session_path.
    const missRes = await fetch(`http://127.0.0.1:${srv.port}/v1/fleet/threads/${noSession.thread_ref}/transcript`, { headers: h });
    expect(missRes.status).toBe(404);
  });

  test('WS raw PTY passthrough negotiates mode=raw, relays initial_b64 + terminal.data + raw_input + resize', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const hub = fleetFor(control);
    const calls: Array<{ method: string; params: any }> = [];
    const rt = (hub as any).makeRt({
      machine_ref: 'mach_local',
      label: '本机',
      kind: 'desktop',
      is_local: true,
      is_hub: true,
      executor: 'native',
      runtimes: ['pi'],
      state: 'connected',
    }, 'yeisme');
    rt.link = {
      state: 'connected',
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === 'terminal.attach') {
          return {
            stream_id: 'st_raw_1',
            mode: 'raw',
            resize_supported: true,
            initial_b64: Buffer.from('\u001b[?1049hHELLO_RAW').toString('base64'),
          };
        }
        if (method === 'terminal.input_raw') return {};
        if (method === 'terminal.resize') return { resized: true };
        return {};
      },
      start() {},
      stop: async () => {},
    } as any;
    (hub as any).rts.set('mach_local', rt);
    const thr = hub.applyAgent(rt, {
      terminal_id: 'nat_raw1',
      agent: 'pi',
      status: 'working',
      cwd: '/tmp/lares-demo',
      title: '原生 PTY 透传测试',
      pty_passthrough: true,
      updated_at: new Date().toISOString(),
    });
    expect(thr.pty_passthrough).toBe(true);

    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/v1/fleet/terminals/${thr.thread_ref}/stream?user_ref=yeisme&mode=raw&cols=110&rows=32`);
    cleanups.push(() => ws.close());

    const msgs: any[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws raw timeout')), 5000);
      ws.onmessage = (ev) => {
        msgs.push(JSON.parse(String(ev.data)));
        if (msgs.some((m) => m.type === 'data' && m.initial === true)) {
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onerror = () => reject(new Error('ws error'));
    });

    expect(calls.some((c) => c.method === 'terminal.attach' && c.params.mode === 'raw' && c.params.cols === 110 && c.params.rows === 32)).toBe(true);
    expect(msgs.some((m) => m.type === 'state' && m.stream_mode === 'raw' && m.resize_supported === true)).toBe(true);
    const initMsg = msgs.find((m) => m.type === 'data' && m.initial === true);
    expect(Buffer.from(initMsg.data_b64, 'base64').toString('utf8')).toBe('\u001b[?1049hHELLO_RAW');

    // Simulate live terminal.data event from lares-node -> WS
    (hub as any).onNodeEvent(rt, 'terminal.data', {
      stream_id: 'st_raw_1',
      seq: 1,
      data_b64: Buffer.from('LIVE_CHUNK').toString('base64'),
    });
    await new Promise((r) => setTimeout(r, 60));
    expect(msgs.some((m) => m.type === 'data' && m.seq === 1 && Buffer.from(m.data_b64, 'base64').toString('utf8') === 'LIVE_CHUNK')).toBe(true);

    // Send raw_input (SGR mouse sequence) & resize from browser -> node
    const mouseB64 = Buffer.from('\u001b[<0;15;8M').toString('base64');
    ws.send(JSON.stringify({ type: 'raw_input', data_b64: mouseB64 }));
    ws.send(JSON.stringify({ type: 'resize', cols: 140, rows: 44 }));
    await new Promise((r) => setTimeout(r, 80));
    expect(calls.some((c) => c.method === 'terminal.input_raw' && c.params.data_b64 === mouseB64)).toBe(true);
    expect(calls.some((c) => c.method === 'terminal.resize' && c.params.cols === 140 && c.params.rows === 44)).toBe(true);
  });
});
