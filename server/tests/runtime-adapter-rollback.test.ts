import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createSeededControlPlane } from '../src/core.js';
import { AcpRuntime } from '../src/runtime/acp.js';
import { RuntimeShadowSwitch, shadowEnvName } from '../src/runtime/shadow.js';
import { acpFixtureScript, acpFixtureSpec, executorProcess } from './executor-process-fixture.js';

const owner = 'yeisme';
const botRef = 'bot_pinax_archivist';

describe('runtime adapter shadow enable and rollback', () => {
  test('shadow ACP commands and turns cannot spawn a child; rollback restores commands', async () => {
    const child = executorProcess(acpFixtureScript(''));
    const spec = acpFixtureSpec(child.bin);
    const sw = new RuntimeShadowSwitch({});
    const observed: unknown[] = [];
    const runtime = new AcpRuntime(spec, {
      enabled: true, shadow: () => sw.isEnabled(spec.kind),
      callbacks: { onNativeMessage: (_thread, event) => observed.push(event) },
    });
    try {
      sw.enable(spec.kind);
      expect(await runtime.sendTurn('bot:fixture', 'private prompt fixture')).toMatchObject({ status: 'unknown' });
      expect(await runtime.runCommand('bot:fixture', 'new', '')).toMatchObject({ status: 'rejected' });
      expect(runtime.probe().state).toBe('unknown');
      expect(observed).toEqual([{ shadow: true, runtime_ref: runtime.runtime_ref }]);
      sw.rollback(spec.kind);
      expect(await runtime.runCommand('bot:fixture', 'new', '')).toMatchObject({ status: 'done' });
      expect(runtime.probe().state).toBe('ready');
    } finally { runtime.dispose(); child.dispose(); }
  });

  test('rolling back Codex preserves the original unknown Run and event and leaves other flags enabled', async () => {
    const child = executorProcess([
      "import { createInterface } from 'node:readline';",
      "import { writeFileSync } from 'node:fs';",
      "writeFileSync(new URL('./spawned', import.meta.url), 'fixture');",
      'for await (const line of createInterface({ input: process.stdin })) {',
      '  const msg = JSON.parse(line);',
      '  if (msg.id !== undefined) console.log(JSON.stringify({ id: msg.id, result: {} }));',
      '}',
    ].join('\n'));
    const originalBin = process.env.PA_CODEX_BIN;
    const originalEnabled = process.env.PA_RUNTIME_CODEX;
    process.env.PA_CODEX_BIN = child.bin;
    process.env.PA_RUNTIME_CODEX = '1';
    const cp = createSeededControlPlane(undefined, owner);
    try {
      const sw = cp.runtimeShadow;
      sw.disable('codex');
      sw.enable('claude_code');
      sw.enable('codex');
      cp.store.bots.get(botRef)!.runtime_ref = 'rt_codex';
      const lane = { owner_ref: owner, thread_kind: 'bot', thread_ref: botRef } as const;
      const before = new Set(cp.store.runs.keys());
      const { message } = cp.sendBotMessage(owner, botRef, { body: 'private shadow prompt fixture' }, 'codex-shadow');
      await cp.flushReplies();
      const run = [...cp.store.runs.values()].find((item) => !before.has(item.ref) && item.runtime_ref === 'rt_codex');
      expect(run).toMatchObject({ status: 'unknown', queue_state: 'unknown' });
      if (!run) throw new Error('Missing shadow Run');
      const runRefs = new Set([run.ref]);
      const evidence = cp.runEvents.list(owner, runRefs);
      expect(evidence).toEqual([expect.objectContaining({ kind: 'turn.finished', status: 'unknown' })]);
      expect(JSON.stringify(evidence)).not.toContain('private shadow prompt fixture');
      const runtime = cp.runtimes.get('rt_codex')!;
      expect(await runtime.runCommand?.('bot:' + botRef, 'model', '')).toMatchObject({ status: 'rejected' });
      expect(existsSync(join(child.dir, 'spawned'))).toBe(false);

      sw.rollback('codex');
      expect(sw.isEnabled('codex')).toBe(false);
      expect(sw.isEnabled('claude_code')).toBe(true);
      expect(cp.store.runs.get(run.ref)).toMatchObject({ status: 'unknown', queue_state: 'unknown' });
      expect(cp.runEvents.list(owner, runRefs)).toEqual(evidence);
      expect(cp.interactionLanes.snapshot(lane)).toMatchObject({ state: 'blocked', active_turn_ref: message.message_ref });
      const next = cp.sendBotMessage(owner, botRef, { body: 'queued after rollback' }, 'codex-after-rollback');
      await cp.flushReplies();
      expect(next.message.delivery_state).toBe('queued');
      expect(existsSync(join(child.dir, 'spawned'))).toBe(false);
      expect(await runtime.runCommand?.('bot:fixture', 'model', '')).toMatchObject({ status: 'done' });
      expect(existsSync(join(child.dir, 'spawned'))).toBe(true);
    } finally {
      cp.dispose();
      child.dispose();
      if (originalBin === undefined) delete process.env.PA_CODEX_BIN;
      else process.env.PA_CODEX_BIN = originalBin;
      if (originalEnabled === undefined) delete process.env.PA_RUNTIME_CODEX;
      else process.env.PA_RUNTIME_CODEX = originalEnabled;
    }
  });

  test('rollback restores an initially enabled kind and retains its recorded diagnostics', () => {
    const sw = new RuntimeShadowSwitch({ [shadowEnvName('codex')]: 'true' });
    sw.disable('codex');
    const row = sw.recordUnknown('codex', 'run-unknown', 'ev-1');
    const evidence = sw.recordEvidence('codex', 'ev-1', 'event gap retained');
    sw.rollback('codex');
    expect(sw.isEnabled('codex')).toBe(true);
    expect(sw.unknown('codex')).toEqual([row]);
    expect(sw.evidenceFor('codex')).toEqual([evidence]);
    expect(sw.evidenceFor('claude_code')).toEqual([]);
  });
});
