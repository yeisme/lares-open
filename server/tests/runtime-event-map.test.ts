import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapAcpMessage, mapClaudeStreamJson, mapCodexMessage, mapPaNativeStep, type PaNativeStep } from '../src/runtime/event-map.js';
import { RUN_EVENT_KINDS, RunEventSpine, type RunEventInput } from '../src/spine/run-events.js';

const owner = 'yeisme';
const dir = join(import.meta.dir, 'fixtures', 'runtime-event-map');
const ctx = { run_id: 'run_map', worktree_path: '/work/repo', at: '2026-11-17T00:00:00.000Z' };
const jsonl = (file: string) => readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

function replay(events: RunEventInput[]) {
  const spine = new RunEventSpine();
  for (const e of events) {
    expect(RUN_EVENT_KINDS).toContain(e.kind);
    expect(e.run_id).toBe('run_map');
    spine.record(owner, e);
  }
  return spine.list(owner, new Set(['run_map']));
}

describe('runtime event maps → run_event.v1', () => {
  test('Codex app-server stream maps 1:1 and ignores unknown / malformed messages', () => {
    const mapped = jsonl('codex.jsonl').flatMap((m) => mapCodexMessage(m, ctx));
    expect(mapped.map((e) => e.kind)).toEqual([
      'session.started', 'turn.started',
      'command.exec', 'approval.requested', 'tool.finished',
      'command.exec', 'tool.finished',
      'tool.started', 'tool.finished',
      'file.changed', 'usage.reported', 'turn.finished',
    ]);
    const exec = mapped[2]!;
    expect(exec).toMatchObject({ tool: 'shell', target: 'bun test', cwd: '/work/repo', source_call_id: 'ce_1', turn_id: 'tu_1' });
    expect(mapped[4]).toMatchObject({ status: 'ok', source_call_id: 'ce_1', ended_at: '2026-11-17T00:00:01.200Z' });
    expect(mapped[6]).toMatchObject({ status: 'denied', source_call_id: 'ce_2' });
    expect(mapped[8]).toMatchObject({ tool: 'apply_patch', status: 'ok' });
    expect(mapped[9]).toMatchObject({ kind: 'file.changed', target: 'src/a.ts' });
    expect(mapped[10]!.tokens).toEqual({ input: 1200, output: 300, cache_read: 800, reasoning: 50, state: 'actual' });
    expect(mapped[11]).toMatchObject({ status: 'ok', turn_id: 'tu_1' });
    expect(mapCodexMessage({ method: 'turn/completed', params: { turn: { id: 'x', status: 'interrupted' } } }, ctx)[0]!.status).toBe('cancelled');
    expect(mapCodexMessage({ method: 'turn/completed', params: { turn: { id: 'x', status: 'failed' } } }, ctx)[0]!.status).toBe('error');

    const events = replay(mapped);
    expect(events).toHaveLength(mapped.length);
    // 正文剥离进 blob，事件行只留引用
    const fileEv = events.find((e) => e.kind === 'file.changed')!;
    expect(JSON.stringify(fileEv)).not.toContain('+b');
    expect(fileEv.evidence_ref).toBeTruthy();
    // 重放幂等
    const spine = new RunEventSpine();
    for (const e of [...mapped, ...mapped]) spine.record(owner, e);
    expect(spine.list(owner, new Set(['run_map']))).toHaveLength(mapped.length);
  });

  test('Claude Code stream-json maps tool_use / tool_result / result usage', () => {
    const mapped = jsonl('claude-stream.jsonl').flatMap((m) => mapClaudeStreamJson(m, ctx));
    expect(mapped.map((e) => e.kind)).toEqual(['session.started', 'tool.started', 'tool.finished', 'tool.started', 'tool.finished', 'usage.reported', 'turn.finished']);
    expect(mapped[1]).toMatchObject({ tool: 'Bash', target: 'bun test', source_call_id: 'toolu_1' });
    expect(mapped[3]).toMatchObject({ tool: 'Edit', target: '/work/repo/src/a.ts' });
    expect(mapped[4]!.status).toBe('error');
    expect(mapped[5]!.tokens).toEqual({ input: 900, output: 120, cache_read: 400, cache_write: 30, state: 'actual' });
    expect(mapped[6]!.status).toBe('ok');
    expect(mapClaudeStreamJson({ type: 'result', subtype: 'error_max_turns', session_id: 's' }, ctx).at(-1)!.status).toBe('error');
    expect(replay(mapped)).toHaveLength(mapped.length);
  });

  test('ACP session/update (recorded dsh transcript) and request_permission', () => {
    const updates = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'acp-dsh-transcript.json'), 'utf8')) as Record<string, unknown>[];
    const mapped = [
      ...updates.map((u) => ({ method: 'session/update', params: { sessionId: 's1', update: u } })),
      { id: 3, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'tc_3', title: 'git push', kind: 'execute' }, options: [] } },
    ].flatMap((m) => mapAcpMessage(m, ctx));
    expect(mapped.map((e) => e.kind)).toEqual(['command.exec', 'tool.finished', 'tool.started', 'tool.finished', 'file.changed', 'approval.requested']);
    expect(mapped[0]).toMatchObject({ tool: 'execute', target: 'ls -la', source_call_id: 'tc_1' });
    expect(mapped[4]).toMatchObject({ target: '/tmp/a.txt' });
    expect(mapped[5]).toMatchObject({ source_call_id: 'approval:tc_3', status: 'unknown' });
    // 裸 update 同样可映射
    expect(mapAcpMessage(updates[2]!, ctx)[0]!.kind).toBe('command.exec');
    const events = replay(mapped);
    expect(events).toHaveLength(mapped.length);
    expect(JSON.stringify(events)).not.toContain('sk-abcdefgh12345678');
  });

  test('rt_pa_native SDK steps map 1:1; unknown kinds are dropped', () => {
    const steps = JSON.parse(readFileSync(join(dir, 'pa-native.json'), 'utf8')) as PaNativeStep[];
    const mapped = steps.flatMap((s) => mapPaNativeStep(s, ctx));
    expect(mapped.map((e) => e.kind)).toEqual(['turn.started', 'tool.started', 'tool.finished', 'approval.requested', 'approval.resolved', 'tool.finished', 'turn.finished']);
    expect(mapped[4]!.status).toBe('ok');
    expect(mapPaNativeStep({ kind: 'approval_wait', status: 'failed', tool: 't', step_ref: 's' }, ctx)[0]!.status).toBe('denied');
    expect(replay(mapped)).toHaveLength(mapped.length);
  });
});
