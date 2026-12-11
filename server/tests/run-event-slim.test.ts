import { describe, expect, test } from 'bun:test';
import { slim, slimText, RunEventSpine } from '../src/spine/run-events.js';

const WT = '/home/someone/.herdr/worktrees/yeisme-agent/lares-brf_1';

describe('run_event.v1 slim()', () => {
  test('event rows keep metadata only: bodies go to a blob, secrets and host paths never appear', () => {
    const spine = new RunEventSpine();
    const owner = 'yeisme';
    const inputs = [
      {
        kind: 'tool.started' as const, tool: 'Edit', target: `${WT}/server/src/foo.ts`, cwd: `${WT}/server`, worktree_path: WT,
        source_call_id: 'tu_1', body: { content: 'export const x = 1;', oldString: 'a', newString: 'b' },
      },
      {
        kind: 'command.exec' as const, tool: 'Bash', target: 'curl -H "Authorization: Bearer sk-abcdefghijklmnop" https://x', worktree_path: WT,
        source_call_id: 'tu_2', body: { command: 'curl -H "Authorization: Bearer sk-abcdefghijklmnop" https://x', env: { OPENAI_API_KEY: 'sk-zzzzzzzzzzzzzzzz' } },
      },
      { kind: 'file.changed' as const, tool: 'apply_patch', target: '/etc/passwd', source_call_id: 'tu_3', body: { patch: '--- a\n+++ b\n' } },
      { kind: 'turn.started' as const, source_call_id: 'turn_1', body: { prompt: '请修复 ghp_abcdefghijklmnopqrstuvwxyz 的问题' } },
    ];
    for (const i of inputs) spine.record(owner, { run_id: 'run_x', source: 'native', ...i });
    const rows = spine.list(owner, new Set(['run_x']));
    expect(rows).toHaveLength(4);
    const text = JSON.stringify(rows);
    for (const key of ['content', 'oldString', 'newString', 'patch', 'prompt', 'command', 'env']) {
      expect(text).not.toContain(`"${key}":`);
    }
    for (const banned of ['export const x', '--- a', '请修复', 'sk-', 'ghp_', '/home/', '/etc/', 'Bearer ']) {
      expect(text).not.toContain(banned);
    }
    expect(rows[0]!.target).toBe('$WT/server/src/foo.ts');
    expect(rows[0]!.cwd).toBe('$WT/server');
    expect(rows[1]!.target).toBe('[redacted]');
    expect(rows[2]!.target).toBe('$HOST/…/passwd');
    // 正文进 blob：可取回，但 key 已脱敏，env 值永不保存
    const blob = spine.blob(owner, rows[1]!.evidence_ref!)!;
    expect(blob.artifact_ref.startsWith('art_')).toBe(true);
    expect(JSON.stringify(blob.body)).not.toContain('sk-');
    expect(blob.body.env).toBeUndefined();
    expect(spine.blob(owner, rows[0]!.evidence_ref!)!.body.content).toBe('export const x = 1;');
    // 别的 owner 拿不到 blob
    expect(spine.blob('other', rows[0]!.evidence_ref!)).toBeUndefined();
  });

  test('target is truncated to 120 chars, tool to 64; missing tokens are unknown, never 0', () => {
    expect(slimText('x'.repeat(300), 120)!.length).toBe(120);
    const { row } = slim({ run_id: 'r', kind: 'usage.reported', source: 'native', tool: 't'.repeat(100), tokens: { state: 'actual' } });
    expect(row.tool!.length).toBe(64);
    expect(row.tokens).toEqual({ state: 'unknown' });
    const hook = slim({ run_id: 'r', kind: 'usage.reported', source: 'hook', tokens: { input: 10, output: 5, state: 'actual' } });
    expect(hook.row.tokens).toBeUndefined();
  });
});
