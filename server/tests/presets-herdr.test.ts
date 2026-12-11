import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { openDualModeAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { fleetFor } from '../src/fleet/service.js';
import { buildDemoControlPlane } from '../src/demo.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    await fn?.();
  }
});

describe('presets, herdr projects & artifact links', () => {
  test('GET /v1/presets and POST /v1/presets/apply are idempotent and preserve user edits', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());
    const h = { 'x-user-ref': 'yeisme', 'content-type': 'application/json' };

    const listRes = await fetch(`http://127.0.0.1:${srv.port}/v1/presets`, { headers: { 'x-user-ref': 'yeisme' } });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { presets: Array<{ id: string }> };
    expect(listJson.presets.map((p) => p.id)).toEqual(['herdr_workspace', 'demo_starter']);

    // Requires Idempotency-Key
    const noKey = await fetch(`http://127.0.0.1:${srv.port}/v1/presets/apply`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ preset: 'herdr_workspace' }),
    });
    expect(noKey.status).toBe(400);

    // Apply herdr_workspace
    const applyRes = await fetch(`http://127.0.0.1:${srv.port}/v1/presets/apply`, {
      method: 'POST',
      headers: { ...h, 'idempotency-key': 'preset-1' },
      body: JSON.stringify({ preset: 'herdr_workspace' }),
    });
    expect(applyRes.status).toBe(201);
    const applyJson = (await applyRes.json()) as { added_projects: number; added_todos: number };
    expect(applyJson.added_projects).toBe(2);
    expect(applyJson.added_todos).toBe(7);

    // Modify one seeded task, then re-apply with a new key -> user edit survives
    const getTodo = await fetch(`http://127.0.0.1:${srv.port}/v1/todos/todo_herdr_term_resize`, { headers: { 'x-user-ref': 'yeisme' } });
    const curTodo = ((await getTodo.json()) as { todo: { revision: number } }).todo;
    const patchTodo = await fetch(`http://127.0.0.1:${srv.port}/v1/todos/todo_herdr_term_resize`, {
      method: 'PATCH',
      headers: { ...h, 'if-match': String(curTodo.revision) },
      body: JSON.stringify({ title: '用户自定义标题保留' }),
    });
    expect(patchTodo.status).toBe(200);

    const apply2 = await fetch(`http://127.0.0.1:${srv.port}/v1/presets/apply`, {
      method: 'POST',
      headers: { ...h, 'idempotency-key': 'preset-2' },
      body: JSON.stringify({ preset: 'demo_starter' }),
    });
    expect(apply2.status).toBe(201);

    const afterTodo = (await (await fetch(`http://127.0.0.1:${srv.port}/v1/todos/todo_herdr_term_resize`, { headers: { 'x-user-ref': 'yeisme' } })).json()) as { todo: { title: string } };
    expect(afterTodo.todo.title).toBe('用户自定义标题保留');
  });

  test('PGlite cold start remains clean and presets persist across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-preset-pglite-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const opened1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    const store1 = await PostgresStore.open(opened1.db, 'yeisme');
    const c1 = new ControlPlane(store1, new FakeHermesAdapter());
    expect(c1.todos.list('yeisme').length).toBe(0);
    expect(c1.todos.listProjects('yeisme').length).toBe(0);

    const srv1 = createServer(c1, 0, '127.0.0.1');
    const r = await fetch(`http://127.0.0.1:${srv1.port}/v1/presets/apply`, {
      method: 'POST',
      headers: { 'x-user-ref': 'yeisme', 'content-type': 'application/json', 'idempotency-key': 'pg-apply-1' },
      body: JSON.stringify({ preset: 'demo_starter' }),
    });
    expect(r.status).toBe(201);
    await store1.flushPersistence();
    srv1.stop();
    await opened1.close();

    const opened2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    const store2 = await PostgresStore.open(opened2.db, 'yeisme');
    const c2 = new ControlPlane(store2, new FakeHermesAdapter());
    expect(c2.todos.listProjects('yeisme').length).toBeGreaterThanOrEqual(5);
    expect(c2.todos.list('yeisme').length).toBeGreaterThanOrEqual(10);
    expect(c2.artifacts.list('yeisme', false, {}).artifacts.length).toBeGreaterThan(0);
    await opened2.close();
  });

  test('PATCH /v1/artifacts/:ref enforces If-Match, scrubs/locks, and filters by thread_ref/tag', async () => {
    const control = buildDemoControlPlane('yeisme');
    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());
    const h = { 'x-user-ref': 'yeisme', 'content-type': 'application/json' };

    const art = control.artifacts.createArtifact('yeisme', {
      kind: 'markdown',
      title: '测试资产',
      mime: 'text/markdown',
      sensitivity: 'private',
      thread_ref: 'thr_demo_1',
      todo_ref: 'todo_demo_1',
      tags: ['初始'],
      collection: '日志',
      content: { text: '# hi' },
    });

    const filtered = await fetch(`http://127.0.0.1:${srv.port}/v1/artifacts?thread_ref=thr_demo_1&tag=%E5%88%9D%E5%A7%8B`, { headers: { 'x-user-ref': 'yeisme' } });
    expect(filtered.status).toBe(200);
    const filteredJson = (await filtered.json()) as { artifacts: Array<{ artifact_ref: string }> };
    expect(filteredJson.artifacts.map((a) => a.artifact_ref)).toEqual([art.artifact_ref]);

    const stale = await fetch(`http://127.0.0.1:${srv.port}/v1/artifacts/${art.artifact_ref}`, {
      method: 'PATCH',
      headers: { ...h, 'if-match': '99' },
      body: JSON.stringify({ tags: ['新标签'] }),
    });
    expect(stale.status).toBe(412);

    const okPatch = await fetch(`http://127.0.0.1:${srv.port}/v1/artifacts/${art.artifact_ref}`, {
      method: 'PATCH',
      headers: { ...h, 'if-match': '1' },
      body: JSON.stringify({ tags: ['#终端', '复盘'], collection: 'Herdr 快照', note: '关键结论' }),
    });
    expect(okPatch.status).toBe(200);
    const patched = ((await okPatch.json()) as { artifact: { tags: string[]; collection: string; revision: number } }).artifact;
    expect(patched.tags).toEqual(['终端', '复盘']);
    expect(patched.collection).toBe('Herdr 快照');
    expect(patched.revision).toBe(2);

    control.store.deviceLocked.set('yeisme', true);
    const lockedPatch = await fetch(`http://127.0.0.1:${srv.port}/v1/artifacts/${art.artifact_ref}`, {
      method: 'PATCH',
      headers: { ...h, 'if-match': '2' },
      body: JSON.stringify({ note: 'blocked' }),
    });
    expect(lockedPatch.status).toBe(423);
  });

  test('POST /v1/todos/from-herdr builds projects/tasks from active fleet threads', async () => {
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    const hub = fleetFor(control);
    const fakeLink = {
      state: 'connected',
      request: async () => ({}),
      start() {},
      stop: async () => {},
    } as any;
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
    rt.link = fakeLink;
    (hub as any).rts.set('mach_local', rt);
    hub.applyAgent(rt, {
      terminal_id: 'term_herdr_9',
      agent: 'pi',
      status: 'blocked',
      cwd: '/tmp/yeisme-agent',
      title: '修复 WS 断线重连',
      updated_at: new Date().toISOString(),
    });

    const srv = createServer(control, 0, '127.0.0.1');
    cleanups.push(() => srv.stop());

    const res = await fetch(`http://127.0.0.1:${srv.port}/v1/todos/from-herdr`, {
      method: 'POST',
      headers: { 'x-user-ref': 'yeisme', 'idempotency-key': 'herdr-sync-1' },
    });
    expect(res.status).toBe(201);
    const data = (await res.json()) as { source: string; todos: Array<{ todo_ref: string; status: string; priority: string }> };
    expect(data.source).toBe('live_threads');
    expect(data.todos[0]?.todo_ref).toBe('todo_thr_mach_local_term_herdr_9');
    expect(data.todos[0]?.status).toBe('blocked');
    expect(data.todos[0]?.priority).toBe('p0');
  });
});

describe('runtime starter bots', () => {
  test('adds the dsh coder only when rt_dsh is enabled, and never touches an existing bot', async () => {
    const { ensureRuntimeStarterBots } = await import('../src/presets.js');
    const control = new ControlPlane(undefined, new FakeHermesAdapter());
    expect(ensureRuntimeStarterBots(control, 'yeisme', {})).toEqual([]);
    expect(ensureRuntimeStarterBots(control, 'yeisme', { PA_RUNTIME_DSH: '1' })).toEqual(['bot_dsh_coder']);
    const bot = control.store.bots.get('bot_dsh_coder')!;
    expect(bot).toMatchObject({ owner_ref: 'yeisme', runtime_ref: 'rt_dsh', display_name: 'DeepSeek 编码助手' });
    bot.display_name = '我改过的名字';
    expect(ensureRuntimeStarterBots(control, 'yeisme', { PA_RUNTIME_DSH: '1' })).toEqual([]);
    expect(control.store.bots.get('bot_dsh_coder')!.display_name).toBe('我改过的名字');
    control.dispose();
  });
});
