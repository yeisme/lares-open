import { afterEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { CodexRuntime } from '../src/runtime/codex.js';
import type { RuntimeDriver, RuntimeTurnMeta, TurnOutcome } from '../src/runtime/registry.js';

const tempDirs: string[] = [];

function makeMockCodexBin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lares-codex-pool-'));
  tempDirs.push(dir);
  const binPath = join(dir, 'mock-codex.mjs');
  writeFileSync(
    binPath,
    `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
let threadSeq = 0;
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { ok: true } });
  } else if (msg.method === 'model/list') {
    send({ id: msg.id, result: { data: [{ id: 'gpt-5-codex' }] } });
  } else if (msg.method === 'thread/start') {
    threadSeq += 1;
    send({ id: msg.id, result: { thread: { id: 'th_' + process.pid + '_' + threadSeq } } });
  } else if (msg.method === 'turn/start') {
    const threadId = msg.params?.threadId;
    const text = msg.params?.input?.[0]?.text ?? '';
    send({ id: msg.id, result: { turn: { id: 'turn_' + process.pid } } });
    setTimeout(() => {
      send({
        method: 'item/agentMessage/delta',
        params: { threadId, delta: 'pid=' + process.pid + ';text=' + text },
      });
      send({
        method: 'turn/completed',
        params: { threadId, turn: { status: 'completed' } },
      });
    }, 30);
  }
}
`,
    'utf8',
  );
  chmodSync(binPath, 0o755);
  return binPath;
}

function makeFakeDriver(
  runtimeRef: string,
  handler: (threadKey: string, text: string, meta?: RuntimeTurnMeta) => Promise<TurnOutcome>,
): RuntimeDriver {
  return {
    runtime_ref: runtimeRef,
    kind: 'codex',
    display_name: 'MockCodex',
    chat: true,
    probe: () => ({
      schema: 'assistant.runtime.v1',
      runtime_ref: runtimeRef,
      kind: 'codex',
      display_name: 'MockCodex',
      transport: 'jsonrpc_stdio',
      state: 'ready',
      detail: 'ready',
      capabilities: {
        chat: true,
        streaming: true,
        approvals: false,
        terminal_mirror: false,
        worktree: false,
        slash_commands: false,
      },
      herdr_supported: true,
      available_commands: [],
      updated_at: new Date().toISOString(),
    }),
    commands: () => [],
    sendTurn: handler,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Bots ExecutionDriver & CodexRuntime pool integration', () => {
  it('isolates CodexRuntime child processes across distinct gatewayLaunch.token_ref scopes without cross-scope dispose', async () => {
    const bin = makeMockCodexBin();
    const rt = new CodexRuntime(true, bin);
    try {
      const launchA = {
        token: 'tok-secret-a',
        token_ref: 'tok_scope_a',
        base_url: 'http://127.0.0.1:19999/v1',
        wire: 'openai-responses' as const,
      };
      const launchB = {
        token: 'tok-secret-b',
        token_ref: 'tok_scope_b',
        base_url: 'http://127.0.0.1:19999/v1',
        wire: 'openai-responses' as const,
      };

      // Run two scopes concurrently — neither should kill or abort the other.
      const [turnA1, turnB1] = await Promise.all([
        rt.sendTurn('bot:alpha', 'hello-a1', { gatewayLaunch: launchA }),
        rt.sendTurn('bot:beta', 'hello-b1', { gatewayLaunch: launchB }),
      ]);

      expect(turnA1.status).toBe('done');
      expect(turnB1.status).toBe('done');
      if (turnA1.status !== 'done' || turnB1.status !== 'done') throw new Error('expected done');

      const pidA1 = /pid=(\d+)/.exec(turnA1.reply)?.[1];
      const pidB1 = /pid=(\d+)/.exec(turnB1.reply)?.[1];
      expect(pidA1).toBeTruthy();
      expect(pidB1).toBeTruthy();
      expect(pidA1).not.toBe(pidB1);

      // Re-run scope A and scope B: both must reuse their original live child process PIDs.
      const turnA2 = await rt.sendTurn('bot:alpha', 'hello-a2', { gatewayLaunch: launchA });
      const turnB2 = await rt.sendTurn('bot:beta', 'hello-b2', { gatewayLaunch: launchB });

      expect(turnA2.status).toBe('done');
      expect(turnB2.status).toBe('done');
      if (turnA2.status !== 'done' || turnB2.status !== 'done') throw new Error('expected done');

      expect(/pid=(\d+)/.exec(turnA2.reply)?.[1]).toBe(pidA1);
      expect(/pid=(\d+)/.exec(turnB2.reply)?.[1]).toBe(pidB1);
    } finally {
      rt.dispose();
    }
  });

  it('routes ProductRun on a non-herdr registered runtime through ExecutionDriver + BotSessionStore', async () => {
    const owner = 'owner_exec_driver';
    const cp = new ControlPlane();
    const calls: Array<{ threadKey: string; text: string; meta?: RuntimeTurnMeta }> = [];
    let nextOutcome: TurnOutcome = { status: 'done', reply: 'implemented feature cleanly' };

    const driver = makeFakeDriver('rt_codex', async (threadKey, text, meta) => {
      calls.push({ threadKey, text, meta });
      return nextOutcome;
    });
    (cp.runtimes as unknown as { drivers: Map<string, RuntimeDriver> }).drivers.set('rt_codex', driver);

    try {
      const goal = cp.createGoal(owner, { title: 'Ship ExecutionDriver integration', success_criteria: 'tests pass' }, 'idem_g_exec');
      const { bot } = cp.createBot(owner, { display_name: 'Codex Builder', job: 'custom' }, 'idem_b_exec');

      // 1st run: done -> completed, BotSession created with fencing_token = 2
      const run1 = await cp.startRun(
        owner,
        goal,
        'lead',
        'user',
        'idem_r_exec_1',
        { runtime_ref: 'rt_codex', bot_ref: bot.bot_ref, brief: 'Implement pooled codex runtime' },
      );
      expect(run1.status).toBe('completed');
      expect(run1.summary).toContain('implemented feature cleanly');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.text).toBe('Implement pooled codex runtime');
      expect(calls[0]?.meta?.runRef).toBe(run1.ref);
      expect(calls[0]?.meta?.botRef).toBe(bot.bot_ref);

      const sessionsAfter1 = cp.botSessions.listByBot(owner, bot.bot_ref);
      expect(sessionsAfter1).toHaveLength(1);
      expect(sessionsAfter1[0]?.runtime_ref).toBe('rt_codex');
      expect(sessionsAfter1[0]?.status).toBe('idle');
      expect(sessionsAfter1[0]?.fencing_token).toBe(2);
      expect(sessionsAfter1[0]?.last_seq).toBe(1);

      const steps1 = cp.artifacts.steps(run1.ref);
      expect(steps1.length).toBeGreaterThanOrEqual(2);
      expect(steps1.every((s) => s.status === 'done')).toBe(true);

      // 2nd run on same bot: reuses active BotSession and increments fencing_token to 3
      nextOutcome = { status: 'done', reply: 'second turn complete' };
      const run2 = await cp.startRun(
        owner,
        goal,
        'lead',
        'user',
        'idem_r_exec_2',
        { runtime_ref: 'rt_codex', bot_ref: bot.bot_ref, brief: 'Follow-up verification' },
      );
      expect(run2.status).toBe('completed');
      const sessionsAfter2 = cp.botSessions.listByBot(owner, bot.bot_ref);
      expect(sessionsAfter2).toHaveLength(1);
      expect(sessionsAfter2[0]?.session_id).toBe(sessionsAfter1[0]?.session_id);
      expect(sessionsAfter2[0]?.fencing_token).toBe(3);

      // 3rd run: rejected -> failed
      nextOutcome = { status: 'rejected', message: 'policy rejected' };
      const run3 = await cp.startRun(
        owner,
        goal,
        'lead',
        'user',
        'idem_r_exec_3',
        { runtime_ref: 'rt_codex', bot_ref: bot.bot_ref, brief: 'Blocked action' },
      );
      expect(run3.status).toBe('failed');
      expect(run3.summary).toContain('policy rejected');

      // 4th run: unknown -> unknown (fail-closed)
      nextOutcome = { status: 'unknown', message: 'stream interrupted' };
      const run4 = await cp.startRun(
        owner,
        goal,
        'lead',
        'user',
        'idem_r_exec_4',
        { runtime_ref: 'rt_codex', bot_ref: bot.bot_ref, brief: 'Uncertain action' },
      );
      expect(run4.status).toBe('unknown');
      expect(cp.botSessions.get(sessionsAfter1[0]!.session_id)?.status).toBe('unknown');
    } finally {
      cp.dispose();
    }
  });
});
