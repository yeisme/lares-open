import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpRuntime } from '../src/runtime/acp.js';
import { buildBuiltinAdapterSpecs } from '../src/runtime/adapters.js';
import { escalateCancel } from '../src/runtime/cancel.js';
import type { RuntimeDriver } from '../src/runtime/registry.js';
import { ACTIVE_BOT, ACTIVE_RUN, gatewayControlPlane } from './gateway-fixture.js';

const dirs: string[] = [];
const prevGrace = process.env.LARES_CANCEL_GRACE_MS;
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  if (prevGrace === undefined) delete process.env.LARES_CANCEL_GRACE_MS;
  else process.env.LARES_CANCEL_GRACE_MS = prevGrace;
});

type Behaviour = 'honors_cancel' | 'exits_on_term' | 'ignores_term';

/** 假 ACP 进程：prompt 永不自行结束；按 behaviour 响应 session/cancel / SIGTERM */
function mockAcp(behaviour: Behaviour) {
  const dir = mkdtempSync(join(tmpdir(), 'lares-cancel-'));
  dirs.push(dir);
  const log = join(dir, 'log.txt');
  const bin = join(dir, 'agent.mjs');
  writeFileSync(bin, `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const log = (s) => appendFileSync(${JSON.stringify(log)}, s + '\\n');
${behaviour === 'ignores_term' ? "process.on('SIGTERM', () => log('term_ignored'));" : ''}
let promptId;
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });
  else if (m.method === 'session/prompt') { promptId = m.id; log('prompt'); }
  else if (m.method === 'session/cancel') {
    log('cancel');
    ${behaviour === 'honors_cancel' ? "send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } });" : ''}
  }
}
`);
  chmodSync(bin, 0o755);
  const spec = { ...buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!, transport: 'acp_stdio' as const, command: bin };
  return { rt: new AcpRuntime(spec, { enabled: true, bin }), log };
}

async function cancelMidTurn(behaviour: Behaviour) {
  process.env.LARES_CANCEL_GRACE_MS = '150';
  const { rt, log } = mockAcp(behaviour);
  try {
    const turn = rt.sendTurn('bot:bot_c', 'work forever');
    for (let i = 0; i < 100 && !(readSafe(log).includes('prompt')); i++) await Bun.sleep(10);
    const result = await rt.cancel('bot:bot_c', 'user');
    const outcome = await turn;
    return { result, outcome, log: readSafe(log) };
  } finally {
    rt.dispose();
  }
}
const readSafe = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

describe('runtime cancel: protocol → TERM → KILL', () => {
  test('agent honors session/cancel → cancelled, turn rejected (not unknown)', async () => {
    const { result, outcome, log } = await cancelMidTurn('honors_cancel');
    expect(log).toContain('cancel');
    expect(result).toBe('cancelled');
    expect(outcome.status).toBe('rejected');
  });

  test('agent ignores cancel but exits on SIGTERM → cancelled', async () => {
    const { result, log } = await cancelMidTurn('exits_on_term');
    expect(log).toContain('cancel');
    expect(result).toBe('cancelled');
  });

  test('agent traps SIGTERM → SIGKILL needed → unknown, turn unknown (reconcile, never re-dispatch)', async () => {
    const { result, outcome, log } = await cancelMidTurn('ignores_term');
    expect(log).toContain('term_ignored');
    expect(result).toBe('unknown');
    expect(outcome.status).toBe('unknown');
  });

  test('no in-flight turn → cancelled without touching the process', async () => {
    const { rt } = mockAcp('honors_cancel');
    expect(await rt.cancel('bot:none', 'user')).toBe('cancelled');
    rt.dispose();
  });

  test('escalateCancel without protocol cancel goes straight to terminate', async () => {
    const steps: string[] = [];
    expect(await escalateCancel({ settled: new Promise(() => {}), terminate: async () => 'none', graceMs: 10, onStep: (s) => steps.push(s) })).toBe('cancelled');
    expect(steps).toEqual(['term']);
    expect(await escalateCancel({ settled: new Promise(() => {}), terminate: async () => 'alive', graceMs: 10 })).toBe('unknown');
  });
});

describe('stopRun with a cancellable runtime', () => {
  function fakeDriver(ref: string, result: 'cancelled' | 'unknown', calls: string[]): RuntimeDriver {
    return {
      runtime_ref: ref, kind: 'acp_custom', display_name: ref, chat: true,
      probe: () => ({ schema: 'assistant.runtime.v1', runtime_ref: ref, kind: 'acp_custom', display_name: ref, state: 'ready', detail: '', transport: 'acp_stdio', herdr_supported: false, available_commands: [], updated_at: new Date().toISOString() }),
      cancel: async (threadKey: string) => { calls.push(threadKey); return result; },
    } as unknown as RuntimeDriver;
  }

  for (const [result, status] of [['cancelled', 'cancelled'], ['unknown', 'reconcile_required']] as const) {
    test(`driver.cancel → ${result} ⇒ run ${status}; gateway token revoked either way`, async () => {
      const g = gatewayControlPlane();
      try {
        const calls: string[] = [];
        (g.cp.runtimes as unknown as { drivers: Map<string, RuntimeDriver> }).drivers.set('rt_cancel_fake', fakeDriver('rt_cancel_fake', result, calls));
        const run = g.cp.store.runs.get(ACTIVE_RUN)!;
        Object.assign(run, { runtime_ref: 'rt_cancel_fake', bot_ref: ACTIVE_BOT, status: 'running' });
        delete (run as { hermes_run_id?: string }).hermes_run_id;
        delete (run as { herdr_terminal_id?: string }).herdr_terminal_id;
        delete (run as { team_ref?: string }).team_ref;
        g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'acp', route_ref: 'route_default', wire: 'openai-chat' });
        expect(g.cp.gateway.hasLiveTokens(ACTIVE_RUN)).toBe(true);
        const stopped = await g.cp.stopRun('yeisme', ACTIVE_RUN);
        expect(calls).toEqual([`bot:${ACTIVE_BOT}`]);
        expect(stopped!.status).toBe(status);
        expect(g.cp.gateway.hasLiveTokens(ACTIVE_RUN)).toBe(false);
      } finally {
        g.dispose();
      }
    });
  }
});
