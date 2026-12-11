import { describe, expect, test } from 'bun:test';
import { dedupeKey, RunEventSpine } from '../src/spine/run-events.js';

const owner = 'yeisme';

describe('run_event.v1 dedupe and layer priority', () => {
  test('same source_call_id is one event; duplicate write returns the existing event_ref with replayed:true', () => {
    const spine = new RunEventSpine();
    const a = spine.record(owner, { run_id: 'run_a', kind: 'tool.started', source: 'native', tool: 'Bash', source_call_id: 'call_1' });
    const b = spine.record(owner, { run_id: 'run_a', kind: 'tool.started', source: 'native', tool: 'Bash', source_call_id: 'call_1' });
    if ('rejected' in a || 'rejected' in b) throw new Error('unexpected reject');
    expect(a.replayed).toBe(false);
    expect(b.replayed).toBe(true);
    expect(b.event.event_ref).toBe(a.event.event_ref);
    expect(a.event.event_ref).toBe(`evt_${a.event.dedupe_key.slice(0, 16)}`);
    expect(spine.list(owner, new Set(['run_a']))).toHaveLength(1);
  });

  test('fallback key uses tool|target|second|ordinal when there is no call id', () => {
    const at = '2026-11-17T10:00:00.400Z';
    const k0 = dedupeKey({ run_id: 'r', kind: 'tool.started', tool: 'Edit', target: 'a.ts', started_at: at }, 0);
    expect(dedupeKey({ run_id: 'r', kind: 'tool.started', tool: 'Edit', target: 'a.ts', started_at: '2026-11-17T10:00:00.900Z' }, 0)).toBe(k0);
    expect(dedupeKey({ run_id: 'r', kind: 'tool.started', tool: 'Edit', target: 'a.ts', started_at: at }, 1)).not.toBe(k0);
  });

  test('native > hook > transcript: lower layers only fill missing fields', () => {
    const spine = new RunEventSpine();
    spine.record(owner, { run_id: 'run_b', kind: 'tool.finished', source: 'native', tool: 'Edit', source_call_id: 'c1', status: 'error', ended_at: '2026-11-17T10:00:02Z' });
    const hook = spine.record(owner, { run_id: 'run_b', kind: 'tool.finished', source: 'hook', tool: 'Edit', source_call_id: 'c1', status: 'ok', target: 'src/a.ts' });
    if ('rejected' in hook) throw new Error('unexpected reject');
    expect(hook.event.status).toBe('error');
    expect(hook.event.source).toBe('native');
    expect(hook.event.ended_at).toBe('2026-11-17T10:00:02Z');
    // 低层补上高层缺的 target
    expect(hook.event.target).toBe('src/a.ts');

    // transcript first, native later: native overrides
    spine.record(owner, { run_id: 'run_b', kind: 'tool.finished', source: 'transcript', source_call_id: 'c2', status: 'unknown' });
    const up = spine.record(owner, { run_id: 'run_b', kind: 'tool.finished', source: 'native', source_call_id: 'c2', status: 'ok' });
    if ('rejected' in up) throw new Error('unexpected reject');
    expect(up.upgraded).toBe(true);
    expect(up.event.status).toBe('ok');
    expect(up.event.source).toBe('native');
  });

  test('replay: hook + slow transcript flush never double-count usage; one usage.reported per turn upgraded unknown → actual', () => {
    const spine = new RunEventSpine();
    const turn = 'turn_1';
    // hook 层报 usage（没有 id，且带 tokens）——tokens 被丢弃
    spine.record(owner, { run_id: 'run_c', kind: 'usage.reported', source: 'hook', turn_id: turn, tokens: { input: 900, output: 90, state: 'actual' } });
    // 流中断，native 只能报 unknown
    spine.record(owner, { run_id: 'run_c', kind: 'usage.reported', source: 'native', turn_id: turn, tokens: { state: 'unknown' }, status: 'unknown' });
    // transcript 慢刷两次（同一 turn）
    const t1 = spine.record(owner, { run_id: 'run_c', kind: 'usage.reported', source: 'transcript', turn_id: turn, tokens: { input: 1000, output: 100, state: 'actual' } });
    const t2 = spine.record(owner, { run_id: 'run_c', kind: 'usage.reported', source: 'transcript', turn_id: turn, tokens: { input: 1000, output: 100, state: 'actual' } });
    if ('rejected' in t1 || 'rejected' in t2) throw new Error('unexpected reject');
    expect(t1.upgraded).toBe(true);
    expect(t2.upgraded).toBe(false);
    const usage = spine.list(owner, new Set(['run_c'])).filter((e) => e.kind === 'usage.reported');
    expect(usage).toHaveLength(1);
    expect(usage[0]!.tokens).toEqual({ input: 1000, output: 100, state: 'actual' });
    // 高层仍是 native（status 不被 transcript 改写）
    expect(usage[0]!.source).toBe('native');
    expect(usage[0]!.status).toBe('unknown');
    const total = usage.reduce((n, e) => n + (e.tokens?.input ?? 0), 0);
    expect(total).toBe(1000);

    // 另一个 turn 是另一条
    spine.record(owner, { run_id: 'run_c', kind: 'usage.reported', source: 'native', turn_id: 'turn_2', tokens: { input: 5, output: 1, state: 'actual' } });
    expect(spine.list(owner, new Set(['run_c'])).filter((e) => e.kind === 'usage.reported')).toHaveLength(2);
  });

  test('a later native actual replaces an earlier estimate; a transcript estimate cannot downgrade actual', () => {
    const spine = new RunEventSpine();
    spine.record(owner, { run_id: 'run_d', kind: 'usage.reported', source: 'native', turn_id: 't', tokens: { input: 10, state: 'estimated' } });
    spine.record(owner, { run_id: 'run_d', kind: 'usage.reported', source: 'native', turn_id: 't', tokens: { input: 12, output: 3, state: 'actual' } });
    spine.record(owner, { run_id: 'run_d', kind: 'usage.reported', source: 'transcript', turn_id: 't', tokens: { input: 99, state: 'estimated' } });
    const [u] = spine.list(owner, new Set(['run_d']));
    expect(u!.tokens).toEqual({ input: 12, output: 3, state: 'actual' });
  });
});
