import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { AcpRuntime, mapAcpUpdate } from '../src/runtime/acp.js';
import { buildBuiltinAdapterSpecs, resolveAdapterCommand } from '../src/runtime/adapters.js';
import type { RuntimeStepEvent } from '../src/runtime/registry.js';
import transcript from './fixtures/acp-dsh-transcript.json' with { type: 'json' };

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('mapAcpUpdate', () => {
  test('maps the fixture transcript and ignores unknown / malformed updates', () => {
    const mapped = (transcript as Record<string, unknown>[]).map(mapAcpUpdate);
    expect(mapped.map((m) => m?.type)).toEqual([
      'thought', 'plan', 'tool_call', 'tool_call_update', 'tool_call_update', 'tool_call', undefined, undefined, undefined,
    ]);
    expect(mapped[2]).toMatchObject({ toolCallId: 'tc_1', title: 'ls -la', kind: 'execute', status: 'pending' });
    expect((mapped[2] as { detail?: string }).detail).toContain('ls -la');
    expect(mapped[4]).toMatchObject({ status: 'completed', detail: 'a.txt\nb.txt' });
    expect(mapped[5]).toMatchObject({ diff: [{ path: '/tmp/a.txt', old_text: 'old' }], locations: ['/tmp/a.txt'] });
    expect(mapped[1]).toMatchObject({ entries: [{ content: 'List files', status: 'in_progress', priority: 'high' }, { content: 'Reply' }] });
  });

  test('truncates oversize detail and diff text', () => {
    const big = 'x'.repeat(20_000);
    const m = mapAcpUpdate({
      sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: big } }, { type: 'diff', path: 'p', newText: big }],
    }) as Extract<RuntimeStepEvent, { toolCallId: string }>;
    expect(m.detail!.length).toBeLessThanOrEqual(2048);
    expect(m.diff![0]!.new_text.length).toBeLessThanOrEqual(8192);
  });
});

describe('PA_DSH_ACP_BRIDGE=1', () => {
  test('resolves to `dsh --profile acp` over acp_stdio', () => {
    const prev = process.env.PA_DSH_ACP_BRIDGE;
    process.env.PA_DSH_ACP_BRIDGE = '1';
    try {
      const dsh = buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!;
      expect(resolveAdapterCommand(dsh)).toMatchObject({ transport: 'acp_stdio', command: 'dsh', args: ['--profile', 'acp'] });
      expect(resolveAdapterCommand(dsh).capabilities).toMatchObject({ approvals: true, slash_commands: true });
      expect(dsh.herdr_compatible).toBe(false);
      expect(dsh.env_allowlist.some((k) => /KEY|TOKEN/.test(k))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.PA_DSH_ACP_BRIDGE;
      else process.env.PA_DSH_ACP_BRIDGE = prev;
    }
  });
});

describe('AcpRuntime onStep + ControlPlane step recording', () => {
  test('replays the transcript through a mock ACP process into onStep', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pa-acp-steps-'));
    dirs.push(dir);
    const fixture = join(dir, 'transcript.json');
    writeFileSync(fixture, JSON.stringify(transcript));
    const bin = join(dir, 'mock.mjs');
    writeFileSync(
      bin,
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
const updates = JSON.parse(readFileSync(${JSON.stringify(fixture)}, 'utf8'));
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });
  else if (m.method === 'session/prompt') {
    for (const update of updates) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } });
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  }
}
`,
    );
    chmodSync(bin, 0o755);
    const spec = { ...buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!, transport: 'acp_stdio' as const, command: bin };
    const control = new ControlPlane();
    const steps: RuntimeStepEvent[] = [];
    const rt = new AcpRuntime(spec, {
      enabled: true,
      bin,
      callbacks: {
        onStep: (k, s, meta) => {
          steps.push(s);
          (control as unknown as { onRuntimeStep: (...a: unknown[]) => void }).onRuntimeStep(spec, k, s, meta);
        },
      },
    });
    try {
      const out = await rt.sendTurn('bot:bot_t', 'go', { owner: 'yeisme', botRef: 'bot_t' });
      expect(out).toEqual({ status: 'done', reply: 'done' });
      expect(steps.length).toBe(6);

      const runtimeTurns = [...(control as unknown as { runtimeTurns: Map<string, { run: { ref: string } }> }).runtimeTurns.values()];
      const turn = runtimeTurns.find((candidate) => control.artifacts.steps(candidate.run.ref).some((step) => step.title === 'ls -la')) ?? runtimeTurns[0]!;
      const runEvents = control.runEvents.list('yeisme', new Set([turn.run.ref]));
      expect(runEvents.map((event) => event.kind)).toEqual(expect.arrayContaining(['turn.started', 'tool.started', 'tool.finished', 'file.changed']));
      expect(runEvents.filter((event) => event.source_call_id === 'tc_1')).toHaveLength(2);
      const { steps: list } = control.listRunSteps('yeisme', turn.run.ref) as { steps: any[] };
      const byKind = (k: string) => list.filter((s) => s.kind === k);
      expect(byKind('think')[0].detail).toContain('list files');
      expect(list.find((s) => s.title === '计划 0/2')?.entries).toHaveLength(2);
      const exec = list.find((s) => s.title === 'ls -la');
      expect(exec).toMatchObject({ status: 'done', status_raw: 'completed', detail: 'a.txt\nb.txt' });
      const edit = list.find((s) => s.kind === 'write');
      expect(edit.diff[0].new_text).toContain('[redacted]');
      expect(edit.diff[0].new_text).not.toContain('sk-abcdefgh');

      (control as unknown as { finishRuntimeTurn: (k: string, o: string) => void }).finishRuntimeTurn('bot:bot_t', 'done');
      const after = control.listRunSteps('yeisme', turn.run.ref).steps as any[];
      expect(after.every((s) => s.status !== 'running')).toBe(true);
    } finally {
      rt.dispose();
      control.dispose();
    }
  });
});

describe('classifyProviderError', () => {
  test('billing / auth / rate-limit errors are definite, others stay unknown', async () => {
    const { classifyProviderError } = await import('../src/runtime/acp.js');
    expect(classifyProviderError('Internal error: turn failed: Insufficient Balance (request_id: x)')).toContain('余额不足');
    expect(classifyProviderError('401 Unauthorized')).toContain('API Key');
    expect(classifyProviderError('429 Too Many Requests')).toContain('限流');
    expect(classifyProviderError('socket hang up')).toBeUndefined();
  });
});
