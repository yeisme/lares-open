import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSeededControlPlane } from '../src/core.js';
import { AcpRuntime } from '../src/runtime/acp.js';
import { OutboxService } from '../src/runtime/outbox.js';
import { OutboxWorker } from '../src/runtime/outbox-worker.js';
import { probeExecutor } from '../src/runtime/probe.js';
import type { RuntimeDriver } from '../src/runtime/registry.js';
import { installRuntimeArtifact, sha256File } from '../src/runtime/supply-chain.js';
import { acpFixtureScript, acpFixtureSpec, executorProcess } from './executor-process-fixture.js';

const owner = 'yeisme';
const botRef = 'bot_pinax_archivist';

describe('runtime failure injection', () => {
  test('a thrown readiness probe projects error and prevents dispatch', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    try {
      let calls = 0;
      const driver: RuntimeDriver = {
        runtime_ref: 'rt_test_probe_loss', kind: 'acp_custom', display_name: 'Probe fixture', chat: true,
        probe: () => { throw new Error('internal readiness diagnostic'); },
        commands: () => [],
        sendTurn: async () => { calls++; return { status: 'done', reply: 'unexpected' }; },
      };
      const { drivers } = cp.runtimes as unknown as { drivers: Map<string, RuntimeDriver> };
      drivers.set(driver.runtime_ref, driver);
      cp.store.bots.get(botRef)!.runtime_ref = driver.runtime_ref;
      expect(cp.probeRuntime(driver.runtime_ref)).toMatchObject({
        state: 'error', detail: 'Runtime readiness probe failed.',
        model_runs: { available: false, detail: 'runtime_error' },
        capabilities: { chat: false, fair_queue: false },
      });
      expect(cp.listRuntimes().find((item) => item.runtime_ref === driver.runtime_ref)?.state).toBe('error');
      const { message } = cp.sendBotMessage(owner, botRef, { body: 'probe fixture' }, 'probe-loss');
      await cp.flushReplies();
      expect(message.delivery_state).toBe('queued');
      expect(calls).toBe(0);
    } finally { cp.dispose(); }
  });

  test('event loss retains evidence from the original Run and only opens one unknown gap', () => {
    const cp = createSeededControlPlane(undefined, owner);
    try {
      const run = cp.store.runs.get('run_team_lead_04')!;
      const stateBefore = { status: run.status, revision: run.revision };
      const known = cp.runEvents.record(owner, { run_id: run.ref, kind: 'tool.started', source: 'native', source_call_id: 'call_before_gap' });
      if (!('event' in known)) throw new Error(known.rejected);
      const correlation = { run_ref: run.ref, owner_ref: owner };
      for (let i = 0; i < 2; i++) {
        cp.store.emit('herdr.events_lost', run.ref, correlation, { state: 'events_lost' }, undefined, 'herdr');
      }
      const gaps = cp.runEvents.openGaps(owner, run.ref);
      expect(gaps).toHaveLength(1);
      expect(gaps[0]).toMatchObject({ kind: 'observability.gap', status: 'unknown' });
      expect(cp.runEvents.openGaps('another-owner', run.ref)).toEqual([]);
      cp.store.emit('herdr.state_changed', run.ref, correlation, { state: 'working' }, undefined, 'herdr');
      expect(cp.runEvents.openGaps(owner, run.ref)).toEqual([]);
      expect(cp.runEvents.list(owner, new Set([run.ref]))).toEqual(expect.arrayContaining([
        known.event,
        expect.objectContaining({ event_ref: gaps[0]!.event_ref, ended_at: expect.any(String) }),
      ]));
      expect(run).toMatchObject(stateBefore);
    } finally { cp.dispose(); }
  });

  test('approval channel rejection cancels the ACP permission and an unconfirmed turn stays unknown', async () => {
    const child = executorProcess(acpFixtureScript([
      "  else if (msg.method === 'session/prompt') {",
      "    send({ id: 'perm_1', method: 'session/request_permission', params: { sessionId: 'sess_test', toolCall: { title: 'Write fixture' }, options: [{ optionId: 'allow', kind: 'allow_once' }] } });",
      "  } else if (msg.id === 'perm_1') {",
      "    process.exit(msg.result?.outcome?.outcome === 'cancelled' ? 17 : 18);",
      '  }',
    ].join('\n')));
    let permissionRequests = 0;
    const runtime = new AcpRuntime(acpFixtureSpec(child.bin), {
      enabled: true, turnTimeoutMs: 1_000,
      callbacks: { onPermissionRequest: async () => { permissionRequests++; throw new Error('approval channel disconnected'); } },
    });
    try {
      const result = await runtime.sendTurn('bot:approval-fixture', 'request permission');
      expect(permissionRequests).toBe(1);
      expect(result).toMatchObject({ status: 'unknown', message: expect.stringContaining('acp process exited (17)') });
    } finally { runtime.dispose(); child.dispose(); }
  });

  test('process loss after claiming an uncertain effect is retired without replay', async () => {
    const outbox = new OutboxService(new Map(), new Map());
    const effect = outbox.enqueueEffect(owner, 'herdr_send', {}, 'run-process-loss');
    const claimedAt = new Date(effect.available_at);
    const restartedAt = new Date(claimedAt.getTime() + 101);
    let calls = 0;
    const runner = () => { calls++; return { status: 'completed' as const }; };
    const first = new OutboxWorker(outbox.effects, runner, { leaseMs: 100, clock: () => claimedAt });
    expect(first.claim('exited-worker')).toEqual([expect.objectContaining({ effect_id: effect.effect_id, status: 'executing', attempt_count: 1 })]);
    const restarted = new OutboxWorker(outbox.effects, runner, { clock: () => restartedAt });
    const next = outbox.enqueueEffect(owner, 'herdr_send', {}, 'run-next-effect', { available_at: effect.available_at });
    await restarted.drain('restarted-worker');
    expect(next.status).toBe('completed');
    expect(calls).toBe(1);
    expect(effect).toMatchObject({ run_ref: 'run-process-loss', status: 'unknown', attempt_count: 1, last_error: expect.stringContaining('reconcile') });
    expect(effect.lease_token).toBeUndefined();
    expect(restarted.claim('restarted-worker')).toEqual([]);
  });

  test('a late worker failure leaves the replacement lease intact', async () => {
    const outbox = new OutboxService(new Map(), new Map());
    const effect = outbox.enqueueEffect(owner, 'herdr_send', {}, 'run-stale-lease', { retry_policy: 'safe_retry' });
    let now = new Date(effect.available_at);
    let start!: () => void;
    let fail!: (error: Error) => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const pending = new Promise<never>((_resolve, reject) => { fail = reject; });
    const first = new OutboxWorker(outbox.effects, () => { start(); return pending; }, { leaseMs: 100, clock: () => now });
    const replacement = new OutboxWorker(outbox.effects, () => ({ status: 'completed' }), { clock: () => now });
    const drained = first.drain('first-worker');
    await started;
    now = new Date(now.getTime() + 101);
    expect(first.claim('first-worker')).toEqual([]);
    first.stop();
    expect(replacement.claim('replacement-worker')).toHaveLength(1);
    const lease = effect.lease_token;
    fail(new Error('first worker disconnected'));
    await drained;
    expect(effect).toMatchObject({ status: 'executing', lease_owner: 'replacement-worker', lease_token: lease, attempt_count: 2 });
    expect(replacement.settle(effect.effect_id, 'replacement-worker', { status: 'completed' }, now, lease)?.status).toBe('completed');
  });

  test('digest mismatch blocks installation and version execution while preserving the installed artifact', () => {
    const child = executorProcess('process.exit(0);');
    try {
      const sha256 = sha256File(child.bin);
      const install = { id: 'fixture', version: '1', source: child.bin, root: child.dir, sha256 };
      const installed = installRuntimeArtifact(install);
      if (!installed.ok) throw new Error(installed.code);
      const previous = readFileSync(installed.path, 'utf8');
      const marker = join(child.dir, 'version-ran');
      writeFileSync(child.bin, "#!/usr/bin/env bun\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(" + JSON.stringify(marker) + ", 'ran');\n");
      expect(installRuntimeArtifact(install)).toMatchObject({ ok: false, code: 'artifact_digest_mismatch' });
      expect(readFileSync(installed.path, 'utf8')).toBe(previous);
      const runtime = new AcpRuntime(acpFixtureSpec(child.bin), { enabled: true });
      try {
        for (const bin of [child.bin, installed.path]) {
          const probe = probeExecutor(runtime, { version: true, manifest: [{ runtime_ref: runtime.runtime_ref, bin, version: '1', sha256, tier: 'T2' }] });
          expect(probe.model_runs).toEqual({ available: false, detail: 'artifact_digest_mismatch' });
          expect(probe.version).toBeUndefined();
        }
        expect(existsSync(marker)).toBe(false);
      } finally { runtime.dispose(); }
    } finally { child.dispose(); }
  });
});
