import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { RunCheckpointStore } from '../src/run-kernel/checkpoint.js';
import { attachAssetBoardsDb, checkpointsFor, createServer } from '../src/http/server.js';
import { LoopAndBudgetGuard } from '../src/runtime/loop-guard.js';
import { AcpRuntime, mapAcpUpdate } from '../src/runtime/acp.js';
import { executorProcess } from './executor-process-fixture.js';

const owner = 'wave9-owner';
const sessions = '/v1/runtimes/acp/sessions';
let control: ControlPlane;
let server: ReturnType<typeof createServer>;
const env = ['PA_AUTH_MODE', 'PA_DSH_ACP_BRIDGE', 'PA_RUNTIME_DSH', 'PA_RUNTIME_SHADOW_DSH'];
let original: (string | undefined)[];
let child: ReturnType<typeof executorProcess> | undefined;

beforeEach(() => {
  original = env.map(k => process.env[k]);
  process.env.PA_AUTH_MODE = 'dev_owner';
});
afterEach(async () => {
  await server?.stop(true);
  control?.dispose();
  child?.dispose();
  child = undefined;
  env.forEach((k, i) => { if (original[i] === undefined) delete process.env[k]; else process.env[k] = original[i]; });
});
function start() {
  control = new ControlPlane();
  server = createServer(control);
}
function request(path: string, method = 'GET', body?: string, user = owner, key?: string) {
  return fetch(new URL(path, server.url), { method, body, headers: {
    ...(user && { 'x-user-ref': user }), ...(key && { 'idempotency-key': key }),
  } });
}
async function json(path: string, method = 'GET', body?: string, user = owner, key?: string, status = 200) {
  const res = await request(path, method, body, user, key);
  expect(res.status).toBe(status);
  return res.json();
}

function startAcp() {
  child = executorProcess([
    "import { createInterface } from 'node:readline';",
    'let seq = 0, pending, failNew = false;',
    'const send = o => console.log(JSON.stringify({ jsonrpc: "2.0", ...o }));',
    'const reply = (id, result) => send({ id, result });',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const { id, method, params } = JSON.parse(line);',
    '  if (method === "initialize") reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true, private: "fixture-private" }, env: { HOME: "/host/private" } } });',
    '  if (method === "session/new") { if (failNew) send({ id, error: { code: -1, message: "fixture-private" } }); else reply(id, { sessionId: "s" + (++seq) }); }',
    '  if (method === "session/cancel") reply(pending, { stopReason: "cancelled" });',
    '  if (method !== "session/prompt") continue;',
    '  const update = patch => send({ method: "session/update", params: { sessionId: params.sessionId, update: patch } });',
    '  const prompt = params.prompt[0].text;',
    '  if (prompt === "fail-new") failNew = true;',
    '  update({ sessionUpdate: "tool_call", toolCallId: "call", kind: "edit", title: "Edit", locations: [{ path: "src/a.ts" }] });',
    '  if (prompt === "wait") { pending = id; continue; }',
    '  update({ sessionUpdate: "tool_call_update", toolCallId: "call", status: "completed", content: [{ type: "diff", path: "src/a.ts", oldText: "before", newText: "sk-" + "fixturecredential " + "x".repeat(9000) }] });',
    '  reply(id, { stopReason: "end_turn" });',
    '}',
  ].join('\n'));
  process.env.PA_DSH_ACP_BRIDGE = child.bin;
  process.env.PA_RUNTIME_DSH = '1';
  process.env.PA_RUNTIME_SHADOW_DSH = '0';
  start();
  const driver = control.runtimes.get('rt_dsh');
  if (!(driver instanceof AcpRuntime)) throw new Error('Fixture ACP driver unavailable');
  return driver;
}

test('mounted ACP inventory and restart use the live owner session and cancel only its active prompt', async () => {
  const driver = startAcp();
  expect(await json(sessions)).toEqual({ items: [] });
  expect((await request(sessions, 'GET', undefined, '')).status).toBe(401);
  expect((await driver.sendTurn('bot:a', 'hello', { owner })).status).toBe('done');
  expect((await driver.sendTurn('bot:b', 'hello', { owner: 'bob' })).status).toBe('done');
  const inventory = await json(sessions);
  expect(inventory).toEqual({ items: [{ runtime_ref: 'rt_dsh', thread_key: 'bot:a', session_id: 's1', state: 'ready',
    protocol_version: '1', capabilities: { loadSession: false, 'promptCapabilities.image': true }, uptime_ms: expect.any(Number),
    last_update_at: expect.any(String), turn_count: 1, ephemeral: true }] });
  expect(Date.parse(inventory.items[0].last_update_at)).toBeFinite();
  expect(inventory.items[0].uptime_ms).toBeGreaterThanOrEqual(0);
  const restart = sessions + '/s1/restart';
  expect((await request(restart, 'POST', undefined, 'bob')).status).toBe(404);
  expect((await request(restart)).status).toBe(405);
  expect((await request(sessions + '/%XX/restart', 'POST')).status).toBe(400);
  control.store.killSwitches.runtime = true;
  expect((await request(restart, 'POST')).status).toBe(503);
  control.store.killSwitches.runtime = false;
  const active = driver.sendTurn('bot:a', 'wait', { owner });
  await activePrompt(driver);
  expect((await json(sessions)).items[0]).toMatchObject({ state: 'busy', turn_count: 2 });
  const result = await json(restart, 'POST');
  expect(result).toEqual({ ok: true, session_id: 's3', restarted_at: expect.any(String) });
  expect(Date.parse(result.restarted_at)).toBeFinite();
  expect((await active).status).toBe('rejected');
  expect((await json(sessions)).items[0]).toMatchObject({ session_id: 's3', state: 'ready', turn_count: 0 });
  expect((await json(sessions, 'GET', undefined, 'bob')).items[0]).toMatchObject({ session_id: 's2', turn_count: 1 });
  expect((await request(restart, 'POST')).status).toBe(404);
  expect((await driver.sendTurn('bot:a', 'fail-new', { owner })).status).toBe('done');
  const failed = await request(sessions + '/s3/restart', 'POST');
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain('fixture-private');
  driver.dispose();
  expect(await json(sessions)).toEqual({ items: [] });
});
async function activePrompt(driver: AcpRuntime) {
  for (let i = 0; i < 100; i++) {
    if (driver.snapshot(owner)[0]?.turn_count === 2) return;
    await Bun.sleep(5);
  }
  throw new Error('Fixture prompt did not start');
}

test('real driver updates preserve bounded redacted acp_meta through SSE, replay steps and spine evidence', async () => {
  const driver = startAcp();
  const abort = new AbortController();
  const stream = await fetch(new URL('/v1/ui/events?cursor=' + control.store.events.length, server.url), {
    headers: { 'x-user-ref': owner, accept: 'text/event-stream' }, signal: abort.signal,
  });
  expect(stream.status).toBe(200);
  const reader = stream.body!.getReader();
  try {
    expect((await driver.sendTurn('bot:projection', 'edit', { owner })).status).toBe('done');
    let frames = '';
    const decoder = new TextDecoder();
    while (!frames.includes('[redacted]') || !frames.endsWith('\n\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error('SSE closed before the tool finished');
      frames += decoder.decode(chunk.value, { stream: true });
    }
    const events = frames.split('\n').filter(l => l.startsWith('data: ')).map(l => JSON.parse(l.slice(6)));
    const started = events.find(e => e.event_type === 'run.step_started' && e.data.title === 'Edit');
    const finished = events.find(e => e.event_type === 'run.step_finished' && e.data.step_ref === started.data.step_ref);
    expect(started.data.acp_meta).toEqual({ runtime_ref: 'rt_dsh', tool_kind: 'edit', locations: ['src/a.ts'] });
    expect(finished.data.acp_meta).toMatchObject({ ...started.data.acp_meta, diff: [{ path: 'src/a.ts', old_text: 'before' }] });
    expect(finished.data.acp_meta.diff[0].new_text).toStartWith('[redacted]');
    expect(finished.data.acp_meta.diff[0].new_text.length).toBe(8192);
    expect(finished.data).toMatchObject(finished.data.acp_meta);
    expect(frames).not.toContain('fixturecredential');
    const run = finished.aggregate_ref;
    const steps = await json('/v1/runs/' + run + '/steps');
    const replay = steps.steps.find((step: { step_ref: string }) => step.step_ref === finished.data.step_ref);
    expect(replay.acp_meta).toEqual(finished.data.acp_meta);
    expect(replay).toMatchObject(finished.data.acp_meta);
    expect(steps.steps.filter((step: { step_ref: string }) => step.step_ref !== finished.data.step_ref)
      .every((step: { acp_meta?: unknown }) => step.acp_meta === undefined)).toBe(true);
    const spine = control.runEvents.list(owner, new Set([run])).find(row => row.kind === 'tool.finished')!;
    expect(control.runEvents.blob(owner, spine.evidence_ref!)?.body.acp_meta).toEqual(finished.data.acp_meta);
    expect((await request('/v1/runs/' + run + '/steps', 'GET', undefined, 'bob')).status).toBe(404);
  } finally { abort.abort(); await reader.cancel().catch(() => {}); }
});

test('ACP sensitive-file diffs redact both sides even when the contents have no token prefix', () => {
  const change = mapAcpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call', locations: [{ path: '.env' }],
    content: [{ type: 'diff', path: '.env', oldText: 'old-value', newText: 'new-value' }] });
  expect(change).toMatchObject({ locations: ['[redacted]'], diff: [{ path: '[redacted]', old_text: '[redacted]', new_text: '[redacted]' }] });
});

test('mounted checkpoint routes compose legacy metadata, restore the named step and fork idempotently', async () => {
  start();
  const ref = 'run:%_9';
  const path = '/v1/runs/' + encodeURIComponent(ref);
  const store = checkpointsFor(control);
  const input = { owner_ref: owner, run_ref: ref, messages_snapshot: [], tool_ledger: [], scratchpad: null, token_usage: { input: null } };
  const guard = new LoopAndBudgetGuard({ correlation_id: 'test', max_steps: 0, max_tokens: 100, max_cost_usd: 5, max_wall_ms: 60000 });
  guard.recordStep({ tokens: 1, cost_usd: 0 });
  const older = await store.save({ ...input, step: 2, guard_state: guard.snapshot() });
  const latest = await store.save({ ...input, step: 7 });
  const alias = path + '/checkpoints/' + encodeURIComponent(older.checkpoint_ref);
  expect(await json(path + '/checkpoints')).toMatchObject({ run_ref: ref, checkpoints: [], step_checkpoints: [{ step: 7 }, { step: 2 }] });
  expect(await json(path + '/resume', 'POST')).toMatchObject({ checkpoint: latest, next_step: 8 });
  expect(await json(path + '/guard-status')).toEqual({ run_ref: ref, status: 'unknown' });
  expect(await json(alias + '/resume', 'POST')).toMatchObject({ ok: true, checkpoint: older, next_step: 3, guard_status: { status: 'blocked' } });
  const body = JSON.stringify({ checkpoint_ref: latest.checkpoint_ref });
  const fork = await json(path + '/fork', 'POST', body, owner, 'retry', 201);
  expect(await json(path + '/fork', 'POST', body, owner, 'retry', 201)).toEqual(fork);
  const child = await json(alias + '/fork', 'POST', undefined, owner, undefined, 201);
  expect(child).toMatchObject({ ok: true, forked_run_id: child.run_ref, checkpoint: { forked_from: { checkpoint_ref: older.checkpoint_ref } } });
  expect(child.run_ref).not.toBe(fork.run_ref);
  expect(await json(alias + '/fork', 'POST', undefined, owner, undefined, 201)).toEqual(child);
  expect(await json('/v1/runs/' + child.run_ref + '/resume', 'POST')).toMatchObject({ next_step: 1 });
  for (const action of ['/checkpoints', '/resume', '/guard-status', '/fork']) {
    const method = ['/resume', '/fork'].includes(action) ? 'POST' : 'GET';
    expect((await request(path + action, method, action === '/fork' ? body : undefined, 'bob', 'key')).status).toBe(404);
  }
  for (const action of ['/resume', '/fork']) {
    expect((await request(alias + action, 'POST', undefined, 'bob')).status).toBe(404);
    expect((await request(path + '/checkpoints/missing' + action, 'POST')).status).toBe(404);
    expect((await request(path + '/checkpoints/%xx' + action, 'POST')).status).toBe(400);
    expect((await request(alias + action, 'POST', body)).status).toBe(400);
    expect((await request(alias + action)).status).toBe(405);
  }
  const implicit = await json(path + '/fork', 'POST', body, owner, undefined, 201);
  expect(await json(path + '/fork', 'POST', body, owner, undefined, 201)).toEqual(implicit);
  expect((await request(path + '/fork', 'POST', '{', owner, 'key')).status).toBe(400);
  expect((await request(path + '/checkpoints', 'POST', '{}')).status).toBe(400); // missing step snapshot
  expect((await request(path + '/checkpoints', 'GET', undefined, '')).status).toBe(401);
});


test('durable HTTP boot reads saved checkpoints and writes forks through the same database', async () => {
  const db = await createPgliteAssistantDb('memory://');
  try {
    await migrateAssistantDb(db.db);
    const writer = new RunCheckpointStore(db.db);
    const checkpoint = await writer.save({ owner_ref: owner, run_ref: 'persisted', step: 3, token_usage: {},
      messages_snapshot: [], tool_ledger: [], scratchpad: null });
    control = new ControlPlane();
    control.runtime.persistence = 'pglite';
    await attachAssetBoardsDb(control, db.db);
    server = createServer(control);
    expect(await json('/v1/runs/persisted/resume', 'POST')).toMatchObject({ checkpoint, next_step: 4 });
    const path = '/v1/runs/persisted/checkpoints/' + encodeURIComponent(checkpoint.checkpoint_ref);
    const child = await json(path + '/fork', 'POST', undefined, owner, undefined, 201);
    expect(await writer.resumeFromLatest(owner, child.run_ref)).toMatchObject({ checkpoint: { forked_from: { checkpoint_ref: checkpoint.checkpoint_ref } } });
  } finally { await db.close(); }
}, 15000);

test('a durable host with missing storage returns 503 without creating a memory checkpoint store', async () => {
  control = new ControlPlane();
  control.runtime.persistence = 'pglite';
  server = createServer(control);
  const res = await request('/v1/runs/missing/checkpoints');
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ error: { code: 'checkpoint_store_unavailable' } });
});
