import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { FleetEventLog, sseResponse } from '../src/fleet/events.js';
import { projectAgent } from '../src/fleet/threads.js';
import type { FleetThread } from '../src/fleet/types.js';
import { FleetHerdrCoreClient } from '../src/runtime/fleet-herdr-client.js';
import { adaptRuntimeDriver, BotSessionStore, normalizeRuntimeRef } from '../src/runtime/execution-driver.js';
import { SessionProcessPool } from '../src/runtime/session-process-pool.js';
import type { RuntimeDriver } from '../src/runtime/registry.js';

function makeThread(overrides: Partial<FleetThread> & { thread_ref: string }): FleetThread {
  const now = new Date().toISOString();
  return {
    machine_ref: 'm_local',
    terminal_id: overrides.thread_ref,
    title: overrides.thread_ref,
    runtime: 'claude',
    status: 'idle',
    raw_status: 'idle',
    priority: 0,
    observability: 'connected',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

describe('Phase 0–3 Herdr, Fleet & Bots Server Evolution', () => {
  it('Phase 0: Fleet SSE never emits wildcard access-control-allow-origin', () => {
    const log = new FleetEventLog();
    const req = new Request('http://127.0.0.1/v1/fleet/events?cursor=0');
    const res = sseResponse(req, undefined, log, 'owner_1', '0');
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('Phase 1: projectAgent tracks revision, completion_seq, state_since, output_at, and stalled', () => {
    const oldTs = new Date(Date.now() - 240_000).toISOString();
    const first = projectAgent(
      'm_local',
      {
        terminal_id: 't1',
        agent: 'claude',
        status: 'working',
        revision: 5,
        completion_seq: 2,
        output_at: oldTs,
        updated_at: oldTs,
      },
      undefined,
      'connected',
    );
    expect(first.revision).toBe(5);
    expect(first.completion_seq).toBe(2);
    expect(first.stalled).toBe(true);
    expect(first.state_since).toBeTruthy();

    const next = projectAgent(
      'm_local',
      {
        terminal_id: 't1',
        agent: 'claude',
        status: 'working',
        revision: 6,
        updated_at: new Date().toISOString(),
      },
      first,
      'connected',
    );
    expect(next.state_since).toBe(first.state_since);
    expect(next.revision).toBe(6);
    expect(next.stalled).toBeUndefined();
  });

  it('Phase 1: FleetHerdrCoreClient dispatches, sends, labels, waits, and stops via FleetHub', async () => {
    const dispatched: FleetThread[] = [];
    const prompted: Array<{ ref: string; text: string }> = [];
    const stopped: string[] = [];
    const fakeHub = {
      overview: () => ({
        machines: [{ machine_ref: 'm_remote', state: 'connected' }],
        threads: dispatched,
      }),
      dispatch: async (_owner: string, input: { machine_ref?: string; runtime: string; prompt: string; title?: string; cwd: string }) => {
        const th = makeThread({
          thread_ref: 'thr_m_remote_p1',
          machine_ref: input.machine_ref === 'auto' ? 'm_remote' : (input.machine_ref ?? 'm_remote'),
          terminal_id: 'p1',
          title: input.title ?? 'p1',
          runtime: input.runtime,
          status: 'running',
          raw_status: 'working',
          revision: 1,
        });
        dispatched.push(th);
        return { thread: th };
      },
      prompt: async (_owner: string, ref: string, text: string) => {
        prompted.push({ ref, text });
      },
      stopThread: async (_owner: string, ref: string) => {
        stopped.push(ref);
      },
    };

    const client = new FleetHerdrCoreClient(() => fakeHub as never, 'owner_1');
    expect(client.isConnected()).toBe(true);

    const spawned = await client.spawnTerminal({
      template_name: 'pa-implementer',
      task_brief: 'implement feature',
      machine_ref: 'm_remote',
      labels: { role: 'implementer' },
    });
    expect(spawned.ok).toBe(true);
    if (!spawned.ok) throw new Error('expected ok');
    expect(spawned.terminal.machine_ref).toBe('m_remote');
    expect(spawned.terminal.labels.role).toBe('implementer');

    const sent = await client.sendToTerminal('p1', 'continue');
    expect(sent.ok).toBe(true);
    expect(prompted).toEqual([{ ref: 'thr_m_remote_p1', text: 'continue' }]);

    const lbl = await client.setLabels('p1', { stage: 'review', role: null });
    expect(lbl.ok).toBe(true);
    expect(lbl.labels).toEqual({ stage: 'review' });

    const waited = await client.waitTerminal('p1', 'self');
    expect(waited.settled).toBe(false);

    const intr = await client.interruptTerminal('p1');
    expect(intr).toEqual({ ok: true, status: 'stopped' });
    expect(stopped).toEqual(['thr_m_remote_p1']);
  });

  it('persists owner-scoped terminal bindings across a database restart and publishes only committed writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-herdr-db-'));
    const thread = makeThread({ thread_ref: 'thr_m_p1', terminal_id: 'p1' });
    const hub = { overview: () => ({ machines: [{ state: 'connected' }], threads: [thread] }), dispatch: async () => ({ thread }) };
    const makeClient = (owner: string) => new FleetHerdrCoreClient(() => hub as never, owner);
    let db = await createPgliteAssistantDb(dir);
    try {
      await migrateAssistantDb(db.db);
      const a = makeClient('a');
      const b = makeClient('b');
      await a.attachDb(db.db);
      await b.attachDb(db.db);
      expect((await a.spawnTerminal({ parent_terminal_id: 'parent', template_name: 'pa-lead', task_brief: 'test', labels: { remove: 'yes' } })).ok).toBe(true);
      expect((await b.setLabels('p1', { role: 'other' })).ok).toBe(true);
      const edits = await Promise.all([a.setLabels('p1', { remove: null, role: 'lead' }), a.setLabels('p1', { branch: 'main' })]);
      expect(edits.every((edit) => edit.ok)).toBe(true);
      await db.close();
      db = await createPgliteAssistantDb(dir);
      const restarted = makeClient('a');
      await restarted.attachDb(db.db);
      const binding = { parent_terminal_id: 'parent', template_name: 'pa-lead', labels: { role: 'lead', branch: 'main' } };
      expect(restarted.getTerminal('p1')).toMatchObject(binding);
      expect(restarted.getTerminal('p1')?.labels).toEqual(binding.labels);
      const other = makeClient('b');
      await other.attachDb(db.db);
      expect(other.getTerminal('p1')?.labels).toEqual({ role: 'other' });
      await db.db.execute(sql`DROP TABLE assistant_herdr_bindings`);
      expect(await restarted.setLabels('p1', { role: 'uncommitted' })).toEqual({ ok: false });
      expect(restarted.getTerminal('p1')).toMatchObject(binding);
      expect(await restarted.spawnTerminal({ template_name: 'pa-reviewer', task_brief: 'test' })).toMatchObject({ ok: false, reason: 'observability_disconnected' });
      expect(restarted.getTerminal('p1')).toMatchObject(binding);
    } finally {
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('Phase 3: normalizeRuntimeRef canonicalizes legacy unprefixed runtime refs', () => {
    expect(normalizeRuntimeRef('herdr_core')).toBe('rt_herdr_core');
    expect(normalizeRuntimeRef('codex')).toBe('rt_codex');
    expect(normalizeRuntimeRef('claude_code')).toBe('rt_claude_code');
    expect(normalizeRuntimeRef('rt_herdr_core')).toBe('rt_herdr_core');
    expect(normalizeRuntimeRef(undefined)).toBeUndefined();
  });

  it('Phase 3: BotSessionStore & adaptRuntimeDriver unify lifecycle and fail-closed restart reconcile', async () => {
    const store = new BotSessionStore();
    const fakeDriver: RuntimeDriver = {
      runtime_ref: 'rt_codex',
      kind: 'codex',
      display_name: 'Codex',
      chat: true,
      probe: () => ({
        schema: 'assistant.runtime.v1',
        runtime_ref: 'rt_codex',
        kind: 'codex',
        display_name: 'Codex',
        transport: 'jsonrpc_stdio',
        state: 'ready',
        detail: 'ready',
        chat: true,
        herdr_supported: true,
        available_commands: [],
        updated_at: new Date().toISOString(),
      }),
      commands: () => [],
      sendTurn: async (_lane, text) => ({ status: 'done', reply: `echo:${text}` }),
    };

    const exec = adaptRuntimeDriver(fakeDriver, store);
    const session = await exec.openSession({
      owner_ref: 'owner_1',
      bot_ref: 'bot_1',
      runtime_ref: 'codex',
    });
    expect(session.runtime_ref).toBe('rt_codex');
    expect(session.status).toBe('active');

    const turn = await exec.submitTurn(session, 'hello');
    expect(turn.status).toBe('done');
    expect(store.get(session.session_id)?.status).toBe('idle');
    expect(store.get(session.session_id)?.fencing_token).toBe(2);

    store.update(session.session_id, { status: 'working' });
    expect(store.markActiveUnknown()).toBe(1);
    expect(store.get(session.session_id)?.status).toBe('unknown');

    const rec = await exec.reconcileSession(store.get(session.session_id)!);
    expect(rec.status).toBe('idle');
    await exec.closeSession(store.get(session.session_id)!);
    expect(store.get(session.session_id)?.status).toBe('closed');
  });

  it('Phase 3: SessionProcessPool isolates concurrent scopes and evicts LRU entries cleanly', () => {
    const disposed: string[] = [];
    const mk = (id: string) => ({ id, dispose: (r?: string) => disposed.push(`${id}:${r ?? ''}`) });
    const pool = new SessionProcessPool<ReturnType<typeof mk>>(2);

    pool.set('tok_a', mk('a'));
    pool.set('tok_b', mk('b'));
    expect(pool.get('tok_a')?.id).toBe('a');
    pool.set('tok_c', mk('c'));

    expect(pool.size()).toBe(2);
    expect(pool.get('tok_b')).toBeUndefined();
    expect(disposed).toEqual(['b:pool_lru_evicted']);

    pool.disposeAll('shutdown');
    expect(pool.size()).toBe(0);
    expect(disposed.length).toBe(3);
  });
});
