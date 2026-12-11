import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';
import { makeFleetSandbox, sleep, waitFor } from './helpers/fleet-env.js';
import { requestToken } from '../src/http/auth.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';

const sb = makeFleetSandbox();
const control = new ControlPlane();
const hub = fleetFor(control);
let server: ReturnType<typeof createServer>;
const base = () => `http://localhost:${server.port}`;
let n = 0;
const call = (path: string, init: RequestInit & { idem?: string | false } = {}) => {
  const { idem, ...rest } = init;
  const headers: Record<string, string> = { 'x-user-ref': 'alice', 'content-type': 'application/json', ...(rest.headers as Record<string, string> | undefined) };
  if (idem !== false && rest.method && rest.method !== 'GET') headers['idempotency-key'] = idem ?? `k${++n}`;
  return fetch(base() + path, { ...rest, headers });
};
const get = async (path: string) => (await call(path)).json() as Promise<any>;
const post = async (path: string, body: unknown, idem?: string) => { const r = await call(path, { method: 'POST', body: JSON.stringify(body), idem }); return { status: r.status, body: await r.json() as any, headers: r.headers }; };
const nodeCall = (ref: string, method: string, params: Record<string, unknown> = {}) => hub.testRt(ref)!.link!.request(method, params);

beforeAll(async () => {
  sb.apply();
  server = createServer(control, 0);
  await hub.start('alice');
  await waitFor(() => hub.machines('alice')[0]?.state === 'connected', 8000, 'local connected');
});
afterAll(async () => { await hub.stop(); server.stop(); sb.restore(); });

describe('fleet local node', () => {
  test('hello makes mach_local connected with node facts', async () => {
    const o = await get('/v1/fleet');
    expect(o.schema).toBe('lares.fleet.v1');
    const m = o.machines.find((x: any) => x.machine_ref === 'mach_local');
    expect(m).toMatchObject({ is_local: true, is_hub: true, state: 'connected', hostname: 'fakehost', executor: 'herdr', runtimes: ['claude', 'codex'] });
    expect(m.ssh_target).toBeUndefined();
    expect(o.hub.machine_ref).toBe('mach_local');
  });

  test('owner isolation: another owner sees no machines', async () => {
    const r = await fetch(`${base()}/v1/fleet/machines`, { headers: { 'x-user-ref': 'bob' } });
    expect((await r.json() as any).machines).toEqual([]);
  });

  test('agents map to threads with priority; status change emits SSE event', async () => {
    const cursor = (await get('/v1/fleet')).cursor;
    const sse = await fetch(`${base()}/v1/fleet/events?cursor=${cursor}`, { headers: { 'x-user-ref': 'alice', accept: 'text/event-stream' } });
    const reader = sse.body!.getReader();
    const mk = (id: string, status: string) => ({ terminal_id: id, agent: 'claude', status, cwd: '/work/lares', title: id, updated_at: new Date().toISOString() });
    for (const [id, st] of [['w1', 'working'], ['b1', 'blocked'], ['d1', 'done'], ['i1', 'idle'], ['u1', 'unknown']] as const) {
      await nodeCall('mach_local', 'test.emit', { event: 'agent.status', data: { agent: mk(id, st) } });
    }
    let text = '';
    const dec = new TextDecoder();
    await waitFor(async () => { const { value } = await reader.read(); text += dec.decode(value); return text.includes('"thread.updated"') && text.includes('thr_mach_local_u1'); }, 5000, 'sse');
    await reader.cancel();
    const { threads } = await get('/v1/fleet/threads');
    const by = Object.fromEntries(threads.map((t: any) => [t.terminal_id, t]));
    expect(by.w1).toMatchObject({ status: 'running', priority: 200, thread_ref: 'thr_mach_local_w1', raw_status: 'working' });
    expect(by.b1).toMatchObject({ status: 'needs_you', priority: 300 });
    expect(by.d1).toMatchObject({ status: 'reported', priority: 100 });
    expect(by.i1).toMatchObject({ status: 'idle', priority: 0 });
    expect(by.u1).toMatchObject({ status: 'unknown', priority: 0 });
    expect(threads[0].terminal_id).toBe('b1'); // sorted by priority
    await waitFor(async () => (await get('/v1/fleet/threads')).threads.find((t: any) => t.terminal_id === 'w1')?.project === 'lares', 3000, 'project enrich');
    // settle: reported -> settled; running cannot be settled
    expect((await post('/v1/fleet/threads/thr_mach_local_d1/settle', {})).body.thread.status).toBe('settled');
    expect((await post('/v1/fleet/threads/thr_mach_local_w1/settle', {})).status).toBe(409);
    const m = (await get('/v1/fleet/machines')).machines[0];
    expect(m.counts).toMatchObject({ running: 1, needs_you: 1, reported: 0 });
  });

  test('cursor beyond head is expired (410)', async () => {
    const r = await call('/v1/fleet/events?cursor=99999999', { headers: { accept: 'text/event-stream' } });
    expect(r.status).toBe(410);
    expect((await r.json() as any).code).toBe('cursor_expired');
  });

  test('sample event updates heat; quota attention counts windows >= 80', async () => {
    await nodeCall('mach_local', 'test.emit', { event: 'sample', data: { at: new Date().toISOString(), cpu_pct: 90, mem_pct: 10, load1: 1, ncpu: 8, uptime_s: 1 } });
    await waitFor(async () => (await get('/v1/fleet/machines')).machines[0].heat === 'burning', 3000, 'heat');
    const t = await get('/v1/fleet/telemetry?window=1h');
    expect(t.series[0].points.length).toBeGreaterThan(0);
    const q = await get('/v1/fleet/quota');
    expect(q.attention).toBe(1);
    expect(q.accounts[0]).toMatchObject({ machine_ref: 'mach_local', provider: 'anthropic' });
  });

  test('placement auto + dispatch (bot via MCP) + idempotency + validation', async () => {
    const pl = await get('/v1/fleet/placement?runtime=claude&cwd=/work/lares');
    expect(pl.candidates[0].machine_ref).toBe('mach_local');
    expect(pl.candidates[0].reasons).toContain('已装 claude');
    expect(pl.candidates[0].reasons).toContain('仓库已在本机');
    expect((await get('/v1/fleet/placement?runtime=gemini')).candidates[0].blocked).toBe('未安装 gemini');

    const noKey = await call('/v1/fleet/threads', { method: 'POST', body: '{}', idem: false });
    expect(noKey.status).toBe(400);
    expect((await noKey.json() as any).error.code).toBe('idempotency_key_required');

    const body = { machine_ref: 'auto', cwd: '/work/lares', runtime: 'claude', prompt: 'do it', title: 'ship fleet' };
    const a = await post('/v1/fleet/threads', body, 'dispatch-1');
    expect(a.status).toBe(201);
    expect(a.body.thread).toMatchObject({ machine_ref: 'mach_local', status: 'running', title: 'ship fleet', dispatched_by: 'user' });
    expect(a.body.placement.machine_ref).toBe('mach_local');
    const b = await post('/v1/fleet/threads', body, 'dispatch-1');
    expect(b.headers.get('idempotency-replayed')).toBe('true');
    expect(b.body.thread.thread_ref).toBe(a.body.thread.thread_ref);
    const starts = ((await nodeCall('mach_local', 'test.calls')) as any).calls.filter((c: any) => c.method === 'agents.start');
    expect(starts.length).toBe(1);
    const conflict = await post('/v1/fleet/threads', { ...body, prompt: 'other' }, 'dispatch-1');
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('idempotency_conflict');
    expect((await post('/v1/fleet/threads', { ...body, runtime: 'gemini' }, 'x2')).body.error.code).toBe('no_placement_available');
    expect((await post('/v1/fleet/threads', { ...body, machine_ref: 'mach_local', runtime: 'gemini' }, 'x2b')).body.error.code).toBe('placement_blocked');
    expect((await post('/v1/fleet/threads', { ...body, cwd: undefined }, 'x3')).status).toBe(400);

    // prompt / read / stop
    const ref = a.body.thread.thread_ref;
    expect((await post(`/v1/fleet/threads/${ref}/prompt`, { text: 'more' })).status).toBe(200);
    expect((await get(`/v1/fleet/threads/${ref}/read?lines=3`)).text).toBe('line 1\nline 2\nline 3');
    expect((await post(`/v1/fleet/threads/${ref}/stop`, {})).body.thread.status).toBe('stopped');

    // MCP dispatch marks bot
    const mcp = new PersonalAssistantMcpServer(control, 'alice');
    const res: any = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lares_fleet_dispatch', arguments: { cwd: '/work/lares', runtime: 'codex', prompt: 'bot job', bot_ref: 'bot_x', idempotency_key: 'm1' } } }, 'alice');
    expect(res.result.structuredContent.thread).toMatchObject({ dispatched_by: 'bot', bot_ref: 'bot_x', runtime: 'codex' });
    const list: any = await mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lares_fleet_list', arguments: { bot_ref: 'bot_x' } } }, 'alice');
    expect(list.result.structuredContent.threads.length).toBe(1);
    const tools: any = await mcp.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, 'alice');
    expect(tools.result.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['lares_fleet_list', 'lares_fleet_dispatch', 'lares_fleet_read', 'lares_fleet_wait']));
    // bots may only read / wait on bot-dispatched threads
    const botRef = res.result.structuredContent.thread.thread_ref;
    const w: any = await mcp.handleRpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'lares_fleet_wait', arguments: { thread_ref: botRef, timeout_s: 1 } } }, 'alice');
    expect(w.result.structuredContent.thread.thread_ref).toBe(botRef);
    for (const tool of ['lares_fleet_wait', 'lares_fleet_read']) {
      const denied = await mcp.handleRpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: tool, arguments: { thread_ref: 'thr_mach_local_b1', timeout_s: 1 } } }, 'alice').catch((e: any) => ({ thrown: e }));
      expect(JSON.stringify(denied)).toContain('thread_not_bot_owned');
    }
    // same idempotency_key with a different dispatch is a conflict, not a replay
    const clash = await mcp.handleRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'lares_fleet_dispatch', arguments: { cwd: '/work/other', runtime: 'codex', prompt: 'different', idempotency_key: 'm1' } } }, 'alice').catch((e: any) => ({ thrown: e }));
    expect(JSON.stringify(clash)).toContain('idempotency_conflict');
    // audit recorded for dispatches
    expect(hub.auditEntries().filter((e) => e.action === 'fleet.thread.dispatch').map((e) => e.detail.dispatched_by)).toEqual(expect.arrayContaining(['user', 'bot']));
  });

  test('runtime kill switch and device lock pause launches (user and bot)', async () => {
    control.store.killSwitches = { ...control.store.killSwitches, runtime: true };
    try {
      const r = await post('/v1/fleet/threads', { machine_ref: 'mach_local', cwd: '/work/lares', runtime: 'codex', prompt: 'x' });
      expect([r.status, r.body.error?.code ?? r.body.code]).toEqual([423, 'kill_switch_active']);
      const mcp = new PersonalAssistantMcpServer(control, 'alice');
      const b = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lares_fleet_dispatch', arguments: { cwd: '/work/lares', runtime: 'codex', prompt: 'x' } } }, 'alice').catch((e: any) => ({ thrown: e }));
      expect(JSON.stringify(b)).toContain('kill_switch_active');
    } finally { control.store.killSwitches = { ...control.store.killSwitches, runtime: false }; }
    control.store.deviceLocked.set('alice', true);
    try {
      const r = await post('/v1/fleet/threads', { machine_ref: 'mach_local', cwd: '/work/lares', runtime: 'codex', prompt: 'x' });
      expect(r.status).toBe(423);
      expect(JSON.stringify(r.body)).toContain('device_locked');
    } finally { control.store.deviceLocked.set('alice', false); }
  });

  test('cross-origin writes are refused; responses never carry ACAO *', async () => {
    const evil = await call('/v1/fleet/machines/probe', { method: 'POST', body: JSON.stringify({ ssh_target: 'fakehost' }), headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(JSON.stringify(await evil.json())).toContain('origin_forbidden');
    const r = await call('/v1/fleet', { headers: { origin: 'https://evil.example' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    const dev = await call('/v1/fleet', { headers: { origin: 'http://localhost:5173' } });
    expect(dev.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
  });

  test('ssh_target validation and fingerprint mismatch never reach ssh', async () => {
    for (const bad of ['-oProxyCommand=x', 'a b', 'host;rm', 'host:22', '', 'a'.repeat(256), 'user@-host', '$(id)']) {
      const r = await post('/v1/fleet/machines/probe', { ssh_target: bad });
      expect(r.status).toBe(400);
    }
    const r = await post('/v1/fleet/machines', { probe_ref: 'probe_nope', confirm_fingerprint: 'SHA256:x' });
    expect(r.status).toBe(404);
    expect((await call('/v1/fleet/machines/mach_local', { method: 'DELETE' })).status).toBe(409);
  });

  test('websocket terminal relays frames and input (audit length only)', async () => {
    const ws = new WebSocket(`ws://localhost:${server.port}/v1/fleet/terminals/thr_mach_local_b1/stream?user_ref=alice`);
    const got: any[] = [];
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)));
    await waitFor(() => got.find((m) => m.type === 'frame' && m.text === 'FRAME-1'), 5000, 'first frame');
    ws.send(JSON.stringify({ type: 'input', text: 'secret-pass' }));
    await waitFor(() => got.find((m) => m.text === 'ECHO:secret-pass'), 5000, 'echo frame');
    ws.send(JSON.stringify({ type: 'keys', keys: ['Ctrl', 'c'] }));
    await waitFor(() => got.find((m) => m.text === 'ECHO:Ctrl+c'), 5000, 'keys frame');
    ws.close();
    await sleep(100);
    const calls = ((await nodeCall('mach_local', 'test.calls')) as any).calls.map((c: any) => c.method);
    expect(calls).toContain('terminal.attach');
    await waitFor(async () => ((await nodeCall('mach_local', 'test.calls')) as any).calls.some((c: any) => c.method === 'terminal.detach'), 3000, 'detach');
    const audits = hub.auditEntries().filter((e) => e.action === 'fleet.terminal.input');
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain('secret-pass');
    expect(audits.reduce((n, a) => n + a.detail.chars, 0)).toBe('secret-pass'.length + 2);
    // unknown thread / non-upgrade
    expect((await call('/v1/fleet/terminals/thr_nope/stream')).status).toBe(426);
    const bad = new WebSocket(`ws://localhost:${server.port}/v1/fleet/terminals/thr_nope/stream?user_ref=alice`);
    await new Promise<void>((r) => { bad.onerror = () => r(); bad.onclose = () => r(); });
  });

  test('access_token query is not accepted on fleet paths (the terminal stream uses a ticket)', () => {
    expect(requestToken(new Request('http://x/v1/fleet/terminals/thr_a/stream?access_token=tok'))).toBeUndefined();
    expect(requestToken(new Request('http://x/v1/fleet/threads?access_token=tok'))).toBeUndefined();
  });

  test('fleet observability disconnect opens a Run gap without changing Run status', async () => {
    const run = {
      ref: 'run_fleet_gap', owner_ref: 'alice', goal_ref: 'goal_fleet_gap', role: 'lead', status: 'running',
      queue_state: 'claimed', trigger: 'fleet', idempotency_key: 'fleet-gap', runtime_ref: 'rt_herdr_core',
      herdr_terminal_id: 'w1', revision: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    } as any;
    control.store.runs.set(run.ref, run);
    try {
      await nodeCall('mach_local', 'test.emit', { event: 'observability', data: { state: 'observability_disconnected' } });
      await waitFor(() => hub.thread('alice', 'thr_mach_local_w1').observability === 'observability_disconnected', 3000, 'observability gap');
      expect(run.status).toBe('running');
      expect(control.runEvents.openGaps('alice', run.ref)).toHaveLength(1);
      await nodeCall('mach_local', 'test.emit', { event: 'observability', data: { state: 'connected' } });
      await waitFor(() => control.runEvents.openGaps('alice', run.ref).length === 0, 3000, 'observability restore');
      expect(run.status).toBe('running');
    } finally {
      control.store.runs.delete(run.ref);
    }
  });

  test('disconnect: offline + observability_disconnected threads are kept, then backoff reconnect', async () => {
    const before = (await get('/v1/fleet/threads')).threads.find((t: any) => t.terminal_id === 'w1');
    const link = hub.testRt('mach_local')!.link!;
    const disconnected = new Promise<void>((resolve) => {
      const off = link.on((event) => {
        if (event.type !== 'disconnected') return;
        off();
        resolve();
      });
    });
    await nodeCall('mach_local', 'test.exit').catch(() => undefined);
    await disconnected;
    await waitFor(async () => (await get('/v1/fleet/machines')).machines[0].state === 'offline', 5000, 'offline');
    const during = (await get('/v1/fleet/threads')).threads.find((t: any) => t.terminal_id === 'w1');
    expect(during.observability).toBe('observability_disconnected');
    expect(during.status).toBe(before.status); // never failed/changed by a disconnect
    expect(await call('/v1/fleet/threads/thr_mach_local_w1/stop', { method: 'POST', body: '{}' }).then((r) => r.status)).toBe(409);
    await waitFor(async () => (await get('/v1/fleet/machines')).machines[0].state === 'connected', 8000, 'reconnected');
    await waitFor(async () => (await get('/v1/fleet/threads')).threads.find((t: any) => t.terminal_id === 'w1')?.observability === 'connected', 5000, 'observability restored');
  });
});
