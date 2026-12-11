import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ControlPlane, createServer } from '../src/core.js';
import { authStore } from '../src/auth/store.js';
import { fleetFor } from '../src/fleet/service.js';
import type { FleetThread } from '../src/fleet/types.js';

const FAKE_NODE = resolve(import.meta.dir, 'helpers/fake-lares-node.ts');
const saved = { ...process.env };
const temps: string[] = [];

afterEach(() => {
  for (const k of ['LARES_NODE_BIN', 'LARES_FLEET_DIR', 'LARES_FLEET_ENABLED', 'PA_AUTH_MODE']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  authStore.reset();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function fakeNodeBin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lares-bind-'));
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

function seedBot(control: ControlPlane, owner: string, botRef: string, displayName: string) {
  const now = new Date().toISOString();
  control.store.bots.set(botRef, {
    bot_ref: botRef,
    owner_ref: owner,
    display_name: displayName,
    role_title: 'Engineer',
    avatar: 'bot',
    persona_prompt: 'help',
    default_runtime: 'claude',
    autonomy_mode: 'balanced',
    created_at: now,
    updated_at: now,
  } as any);
}

describe('Fleet thread <-> bot binding (Module B)', () => {
  test('bind, rebind, unbind, query filters, persistence across agent refresh, and owner isolation', async () => {
    process.env.LARES_NODE_BIN = fakeNodeBin();
    process.env.PA_AUTH_MODE = 'dev_owner';
    const control = new ControlPlane();
    seedBot(control, 'alice', 'bot_alpha', 'Alpha Bot');
    seedBot(control, 'alice', 'bot_beta', 'Beta Bot');
    seedBot(control, 'bob', 'bot_bob_only', 'Bob Bot');

    const server = createServer(control, 0);
    const hub = fleetFor(control);
    await hub.start('alice');
    await waitLocalConnected(hub, 'alice');

    const base = `http://127.0.0.1:${server.port}`;
    const aliceH = { 'x-user-ref': 'alice', 'content-type': 'application/json' };
    const bobH = { 'x-user-ref': 'bob', 'content-type': 'application/json' };

    try {
      const rt = hub.testRt('mach_local')!;
      const t1 = hub.applyAgent(rt, {
        terminal_id: 'term_bind_1',
        agent: 'claude',
        status: 'working',
        title: 'Task One',
        cwd: '/work/lares',
        updated_at: new Date().toISOString(),
      });
      const t2 = hub.applyAgent(rt, {
        terminal_id: 'term_bind_2',
        agent: 'codex',
        status: 'idle',
        title: 'Task Two',
        cwd: '/work/lares',
        updated_at: new Date().toISOString(),
      });
      const t3 = hub.applyAgent(
        rt,
        {
          terminal_id: 'term_bind_3',
          agent: 'pi',
          status: 'working',
          title: 'Dispatched Task',
          cwd: '/work/lares',
          updated_at: new Date().toISOString(),
        },
        { dispatched_by: 'bot', bot_ref: 'bot_alpha', binding_source: 'dispatched', bound_at: new Date().toISOString() },
      );

      expect(t1.bot_ref).toBeUndefined();
      expect(t3.bot_ref).toBe('bot_alpha');
      expect(t3.binding_source).toBe('dispatched');
      expect(t3.bound_at).toBeTruthy();

      // 1. Unassigned query returns t1 and t2 (and any other unassigned threads), not t3
      const unassignedRes = await fetch(`${base}/v1/fleet/threads?unassigned=true`, { headers: { 'x-user-ref': 'alice' } });
      expect(unassignedRes.status).toBe(200);
      const unassignedBody = (await unassignedRes.json()) as { threads: FleetThread[] };
      expect(unassignedBody.threads.some((x) => x.thread_ref === t1.thread_ref)).toBe(true);
      expect(unassignedBody.threads.some((x) => x.thread_ref === t2.thread_ref)).toBe(true);
      expect(unassignedBody.threads.some((x) => x.thread_ref === t3.thread_ref)).toBe(false);

      // 2. Bind t1 to bot_alpha via PATCH
      const bindRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({ bot_ref: 'bot_alpha' }),
      });
      expect(bindRes.status).toBe(200);
      const bindBody = (await bindRes.json()) as { schema: string; thread: FleetThread };
      expect(bindBody.schema).toBe('lares.fleet.thread.binding.v1');
      expect(bindBody.thread.bot_ref).toBe('bot_alpha');
      expect(bindBody.thread.binding_source).toBe('manual');
      expect(bindBody.thread.bound_at).toBeTruthy();

      // 3. 1 Bot : N Threads — bot_alpha now has t1 and t3
      const alphaRes = await fetch(`${base}/v1/fleet/threads?bot_ref=bot_alpha`, { headers: { 'x-user-ref': 'alice' } });
      expect(alphaRes.status).toBe(200);
      const alphaBody = (await alphaRes.json()) as { threads: FleetThread[] };
      const alphaRefs = alphaBody.threads.map((x) => x.thread_ref);
      expect(alphaRefs).toContain(t1.thread_ref);
      expect(alphaRefs).toContain(t3.thread_ref);
      expect(alphaRefs).not.toContain(t2.thread_ref);

      // 4. Agent status refresh preserves binding fields
      const refreshed = hub.applyAgent(rt, {
        terminal_id: 'term_bind_1',
        agent: 'claude',
        status: 'done',
        title: 'Task One',
        cwd: '/work/lares',
        updated_at: new Date().toISOString(),
      });
      expect(refreshed.bot_ref).toBe('bot_alpha');
      expect(refreshed.binding_source).toBe('manual');
      expect(refreshed.bound_at).toBe(bindBody.thread.bound_at);

      // 5. Rebind t1 from bot_alpha to bot_beta (1 Thread : at most 1 Bot)
      const rebindRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({ bot_ref: 'bot_beta' }),
      });
      expect(rebindRes.status).toBe(200);
      const rebindBody = (await rebindRes.json()) as { thread: FleetThread };
      expect(rebindBody.thread.bot_ref).toBe('bot_beta');
      expect(rebindBody.thread.binding_source).toBe('manual');

      // 6. Unbind t1 with { bot_ref: null }
      const unbindRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({ bot_ref: null }),
      });
      expect(unbindRes.status).toBe(200);
      const unbindBody = (await unbindRes.json()) as { thread: FleetThread };
      expect(unbindBody.thread.bot_ref).toBeUndefined();
      expect(unbindBody.thread.bound_at).toBeUndefined();
      expect(unbindBody.thread.binding_source).toBe('unassigned');

      // 7. Audit entries recorded
      const audits = hub.auditEntries();
      const bindAudits = audits.filter((a) => a.action === 'fleet.thread.bind' && a.detail.thread_ref === t1.thread_ref);
      const unbindAudits = audits.filter((a) => a.action === 'fleet.thread.unbind' && a.detail.thread_ref === t1.thread_ref);
      expect(bindAudits.length).toBe(2);
      expect(bindAudits[1]!.detail.previous_bot_ref).toBe('bot_alpha');
      expect(bindAudits[1]!.detail.bot_ref).toBe('bot_beta');
      expect(unbindAudits.length).toBe(1);
      expect(unbindAudits[0]!.detail.previous_bot_ref).toBe('bot_beta');

      // 8. Error cases & owner isolation
      const missingBotRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({ bot_ref: 'bot_does_not_exist' }),
      });
      expect(missingBotRes.status).toBe(404);

      const foreignBotRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({ bot_ref: 'bot_bob_only' }),
      });
      expect(foreignBotRes.status).toBe(404);

      const foreignThreadRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: bobH,
        body: JSON.stringify({ bot_ref: 'bot_bob_only' }),
      });
      expect(foreignThreadRes.status).toBe(404);

      const badPayloadRes = await fetch(`${base}/v1/fleet/threads/${encodeURIComponent(t1.thread_ref)}/binding`, {
        method: 'PATCH',
        headers: aliceH,
        body: JSON.stringify({}),
      });
      expect(badPayloadRes.status).toBe(400);
    } finally {
      await hub.stop();
      server.stop();
    }
  });
});
