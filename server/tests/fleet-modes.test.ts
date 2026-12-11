import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import { fleetFor } from '../src/fleet/service.js';
import { sshTargetProblem } from '../src/fleet/node-link.js';
import { scorePlacement } from '../src/fleet/placement.js';
import { attentionItems, runtimeQuota } from '../src/fleet/quota.js';

const saved = { ...process.env };
afterEach(() => { for (const k of ['LARES_FLEET_ENABLED', 'LARES_FLEET_FIXTURE', 'LARES_NODE_BIN', 'LARES_NODE_DIST']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const h = { 'x-user-ref': 'alice' };

describe('fleet modes', () => {
  test('disabled: overview is empty with hub info, writes are 404 feature_disabled', async () => {
    process.env.LARES_FLEET_ENABLED = 'false';
    const control = new ControlPlane();
    const server = createServer(control, 0);
    await fleetFor(control).start('alice');
    const o: any = await (await fetch(`http://localhost:${server.port}/v1/fleet`, { headers: h })).json();
    expect(o).toMatchObject({ schema: 'lares.fleet.v1', machines: [], threads: [], hub: { machine_ref: 'mach_local' } });
    const w = await fetch(`http://localhost:${server.port}/v1/fleet/threads`, { method: 'POST', headers: { ...h, 'idempotency-key': 'k' }, body: '{}' });
    expect(w.status).toBe(404);
    server.stop();
  });

  test('missing local binary: mach_local is error/node_binary_missing and nothing is spawned', async () => {
    process.env.LARES_NODE_BIN = '/definitely/missing/lares-node';
    const control = new ControlPlane();
    const hub = fleetFor(control);
    await hub.start('alice');
    expect(hub.machines('alice')[0]).toMatchObject({ machine_ref: 'mach_local', state: 'error', state_reason: 'node_binary_missing' });
    await hub.stop();
  });

  test('fixture: 20 machines, 22 threads incl. needs_you and hot machines, visible to any owner', async () => {
    process.env.LARES_FLEET_FIXTURE = '1';
    const control = new ControlPlane();
    const server = createServer(control, 0);
    await fleetFor(control).start('alice');
    const o: any = await (await fetch(`http://localhost:${server.port}/v1/fleet`, { headers: { 'x-user-ref': 'carol' } })).json();
    expect(o.machines.length).toBe(20);
    expect(o.threads.length).toBe(22);
    expect(o.counts.needs_you).toBeGreaterThan(0);
    expect(new Set(o.machines.map((m: any) => m.heat))).toEqual(new Set(['cool', 'warm', 'burning']));
    expect(o.machines.some((m: any) => m.state === 'offline')).toBe(true);
    server.stop();
  });

  test('ssh_target validator and placement scoring (Chinese reasons)', () => {
    expect(sshTargetProblem('devbox')).toBeUndefined();
    expect(sshTargetProblem('me@10.0.0.2')).toBeUndefined();
    expect(sshTargetProblem('host:22')).toBeDefined(); // host:port is rejected
    expect(sshTargetProblem('-x')).toBeDefined();
    const mk = (cpu: number) => ({ machine_ref: 'm', label: 'm', kind: 'server' as const, is_local: false, is_hub: false, executor: 'native' as const, runtimes: ['codex'], state: 'connected' as const, heat: 'cool' as const, counts: { running: 0, needs_you: 0, reported: 0, total: 0 }, last_sample: { at: '', cpu_pct: cpu, mem_pct: 1, load1: 0.1, ncpu: 8, uptime_s: 1 } });
    const a = scorePlacement({ machine: mk(12), runtime: 'codex', running: 0, hasRepo: true });
    expect(a.reasons).toEqual(expect.arrayContaining(['负载低 12%', '已装 codex', '仓库已在本机']));
    expect(scorePlacement({ machine: mk(90), runtime: 'codex', running: 3, quota: { provider: 'openai', used_pct: 90, estimated: false } }).score).toBeLessThan(a.score);
  });

  test('quota-aware placement: provider-matched, stale windows ignored, exhausted blocks until reset', () => {
    const now = Date.parse('2026-11-13T06:00:00Z');
    const soon = new Date(now + 3600_000).toISOString(), past = new Date(now - 60_000).toISOString();
    const accts = [
      { provider: 'openai' as const, account_label: 'codex@a', windows: [{ kind: 'burst_5h' as const, used_pct: 100, resets_at: soon, source: 'measured' as const }, { kind: 'weekly' as const, used_pct: 40, source: 'measured' as const }] },
      { provider: 'anthropic' as const, account_label: 'claude@a', windows: [{ kind: 'burst_5h' as const, used_pct: 95, resets_at: past, source: 'measured' as const }, { kind: 'weekly' as const, used_pct: 30, source: 'estimated' as const }] },
    ];
    expect(runtimeQuota(accts, 'codex', now)).toMatchObject({ provider: 'openai', used_pct: 100, resets_at: soon });
    expect(runtimeQuota(accts, 'claude', now)).toMatchObject({ used_pct: 30, estimated: true }); // the 95% window already reset
    expect(runtimeQuota(accts, 'pi', now)).toBeUndefined(); // multi-provider CLI: no signal, no penalty
    const mk = { machine_ref: 'm', label: 'm', kind: 'server' as const, is_local: false, is_hub: false, executor: 'native' as const, runtimes: ['codex', 'claude', 'pi'], state: 'connected' as const, heat: 'cool' as const, counts: { running: 0, needs_you: 0, reported: 0, total: 0 } };
    const codex = scorePlacement({ machine: mk, runtime: 'codex', running: 0, quota: runtimeQuota(accts, 'codex', now) });
    expect(codex.blocked).toMatch(/^额度已用完，.*重置$/);
    const claude = scorePlacement({ machine: mk, runtime: 'claude', running: 0, quota: runtimeQuota(accts, 'claude', now) });
    expect(claude.blocked).toBeUndefined();
    expect(claude.reasons).toContain('额度充足 已用 30%（估算）');
    expect(attentionItems(accts.map((a) => ({ ...a, machine_ref: 'm' })), now)).toEqual([
      { machine_ref: 'm', provider: 'openai', account_label: 'codex@a', kind: 'burst_5h', used_pct: 100, resets_at: soon, source: 'measured' },
    ]);
  });
});
