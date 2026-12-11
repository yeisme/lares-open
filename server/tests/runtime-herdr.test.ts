import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpHerdrMirror } from '../src/runtime/acp-mirror.js';
import { FleetEventLog } from '../src/fleet/events.js';
import { ControlPlane } from '../src/core.js';
import type { FleetHub } from '../src/fleet/service.js';
import { projectAgent } from '../src/fleet/threads.js';
import { FleetHerdrCoreClient } from '../src/runtime/fleet-herdr-client.js';

test('the Herdr runtime reuses the bound Fleet thread and reconciles node projections', async () => {
  const owner = 'yeisme';
  const thread = projectAgent('mach_local', {
    terminal_id: 'term_1', agent: 'pi', status: 'working', revision: 1, updated_at: new Date().toISOString(),
  }, undefined, 'connected');
  let online = false;
  let dispatches = 0;
  const prompts: string[] = [];
  const stops: string[] = [];
  let refreshes = 0;
  const machine = { owner, observability: 'connected', liveTerminals: new Set([thread.terminal_id]) };
  const hub = {
    testRt: () => machine,
    refreshAgents: async () => { refreshes++; },
    overview: () => ({ machines: [{ state: online ? 'connected' : 'offline' }], threads: dispatches ? [thread] : [] }),
    dispatch: async () => { dispatches++; return { thread }; },
    prompt: async (_owner: string, ref: string, text: string) => { expect(ref).toBe(thread.thread_ref); prompts.push(text); },
    stopThread: async (_owner: string, ref: string) => { stops.push(ref); },
  };
  const client = new FleetHerdrCoreClient(() => hub as unknown as FleetHub, owner);
  const control = new ControlPlane(undefined, undefined, client);
  try {
    const driver = control.runtimes.get('rt_herdr_core')!;
    expect(driver.probe().capabilities?.chat).toBe(false);
    expect((await client.spawnTerminal({ template_name: 'pa-lead', task_brief: 'offline' })).ok).toBe(false);
    online = true;
    expect(control.probeRuntime(driver.runtime_ref)).toMatchObject({ state: 'ready', capabilities: { chat: true } });
    expect(await driver.sendTurn!('bot:b1', 'start')).toMatchObject({ status: 'done' });
    expect(await driver.sendTurn!('bot:b1', 'continue')).toMatchObject({ status: 'done' });
    expect(dispatches).toBe(1);
    expect(prompts).toEqual(['continue']);
    online = false;
    expect(await driver.cancel!('bot:b1', 'user')).toBe('unknown');
    online = true;
    expect(await driver.cancel!('bot:b1', 'user')).toBe('cancelled');
    expect(stops).toEqual([thread.thread_ref]);
    const goal = control.createGoal(owner, { title: 'Projection', success_criteria: 'Check state mapping' });
    const run = await control.startRun(owner, goal, 'lead', 'user', 'fleet-projection', { runtime_ref: 'rt_herdr_core' });
    expect(run.status).toBe('running');
    thread.raw_status = 'blocked';
    await control.checkHerdrLiveness();
    expect(control.eventsSince(owner, 0)).toContainEqual(expect.objectContaining({ event_type: 'run.subagent_blocked' }));
    thread.raw_status = 'done';
    await control.checkHerdrLiveness();
    expect(run.status).toBe('completed');
    expect(goal.status).toBe('active');
    const inspect = { owner_ref: owner, run_ref: run.ref, command_ref: 'cmd', payload_digest: 'digest', revision: 1, opaque_refs: ['herdr:term_1'] };
    expect((await client.inspect({ ...inspect, owner_ref: 'other' })).outcome).toBe('insufficient');
    expect(refreshes).toBe(0);
    expect((await client.inspect(inspect)).outcome).toBe('effect_confirmed');
    expect(refreshes).toBe(1);
    machine.liveTerminals.clear();
    expect((await client.inspect(inspect)).outcome).toBe('insufficient');
  } finally {
    control.dispose();
  }
});

test('ACP mirror follows owner-visible local Fleet projections and releases its subscription', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-projected-mirror-'));
  const events = new FleetEventLog();
  let online = false;
  const calls: string[] = [];
  const link = {
    state: 'connected', spec: { transport: 'local' },
    request: async (rpc: string, { method }: { method: string }) => {
      expect(rpc).toBe('acp.mirror');
      calls.push(method);
      if (method === 'workspace.list') return { workspaces: [{ workspace_id: 'ws', label: 'lares 镜像' }] };
      if (method === 'tab.list') return { tabs: [{ tab_id: 'tab', label: 'My bot' }] };
      throw new Error('unexpected operation ' + method);
    },
  };
  const hub = {
    events, machines: (owner: string) => owner === 'a' ? [{ machine_ref: 'mach_local', is_local: true, state: online ? 'connected' : 'offline', herdr: { available: true } }] : [],
    assertLaunchAllowed: () => {}, testRt: () => ({ link }),
  };
  const mirror = AcpHerdrMirror.fromFleet(hub as unknown as FleetHub, 'a', { dir });
  try {
    mirror.turnStart('bot:b', 'first turn', 'My bot');
    expect(await mirror.ensureTab('bot:b', 'My bot')).toBeUndefined();
    online = true;
    const thread = projectAgent('mach_local', { terminal_id: 't', agent: 'pi', status: 'idle', updated_at: new Date().toISOString() }, undefined, 'connected');
    thread.bot_ref = 'b';
    events.push('other', { type: 'thread.updated', thread });
    events.push('a', { type: 'thread.updated', thread: { ...thread, machine_ref: 'remote' } });
    expect(calls).toEqual([]);
    events.push('a', { type: 'thread.updated', thread });
    expect(calls).toEqual(['workspace.list']);
    expect(await mirror.ensureTab('bot:b', 'My bot')).toBe('tab');
    expect(calls).toEqual(['workspace.list', 'tab.list']);
    mirror.disconnectFleet();
    events.push('a', { type: 'machine.updated', machine_ref: 'mach_local' });
    expect(await mirror.ensureTab('bot:b', 'My bot')).toBeUndefined();
    expect(calls).toHaveLength(2);
  } finally {
    mirror.disconnectFleet();
    rmSync(dir, { recursive: true, force: true });
  }
});
