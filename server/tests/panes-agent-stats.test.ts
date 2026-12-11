import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer, type Run } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { paneServiceFor } from '../src/panes/index.js';
import { computeRollup } from '../src/stats/rollup.js';
import { computeSwimlane } from '../src/stats/routes.js';

const OWNER = 'yeisme';
const BOT = 'bot_research_lead';
const base = { thread_kind: 'bot', thread_ref: BOT };

describe('Phase 3: agent-set panes', () => {
  test('sets markdown/table/chart panes, strips raw HTML and secrets, merges into the deck', () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    const panes = paneServiceFor(cp);
    const md = panes.setAgentPane(OWNER, undefined, {
      ...base,
      kind: 'agent_markdown',
      title: '<b>进度</b>',
      content: '# 标题\n<script>alert(1)</script>密钥 sk-abcdefghijklmnopqrstuvwxyz987654 [x](javascript:alert(1))',
    }).pane as { title: string; content: { markdown: string }; sanitized: { stripped_html: boolean } };
    expect(md.title).toBe('进度');
    expect(md.content.markdown).not.toContain('<script>');
    expect(md.content.markdown).not.toContain('sk-abcdef');
    expect(md.content.markdown).not.toContain('javascript:');
    expect(md.sanitized.stripped_html).toBe(true);

    panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_table', content: { columns: ['a', '<i>b</i>'], rows: [[1, '<u>x</u>']] } });
    panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_chart', content: { type: 'line', x: ['d1'], series: [{ name: 's', data: [1] }] } });
    const deck = panes.getThreadPaneDeck(OWNER, 'bot', BOT) as { recommended_pane: string; agent_panes: unknown[]; available_panes: string[] };
    expect(deck.agent_panes).toHaveLength(3);
    expect(deck.recommended_pane).toBe('agent_markdown');
    expect(deck.available_panes).toContain('agent_chart');
  });

  test('enforces caps, validation, pane limit, owner scoping and device lock', () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    const panes = paneServiceFor(cp);
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_markdown', content: 'x'.repeat(65 * 1024) })).toThrow('64 KiB');
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_chart', content: { type: 'pie3d', series: [] } })).toThrow('chart type');
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_table', content: { columns: ['a'], rows: Array.from({ length: 201 }, () => [1]) } })).toThrow('200 rows');
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'bogus', content: 'x' })).toThrow('kind must be');
    expect(() => panes.setAgentPane('someone_else', undefined, { ...base, kind: 'agent_markdown', content: 'x' })).toThrow('not found');

    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) ids.push((panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_markdown', content: `p${i}` }).pane as { pane_id: string }).pane_id);
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_markdown', content: 'overflow' })).toThrow('At most 12');

    const arranged = panes.layoutAgentPanes(OWNER, { ...base, order: [ids[2]!, ids[0]!], pinned: [ids[5]!], archive: [ids[1]!] }) as Array<{ pane_id: string }>;
    expect(arranged[0]!.pane_id).toBe(ids[5]!);
    expect(arranged.map((p) => p.pane_id)).not.toContain(ids[1]!);
    expect(() => panes.layoutAgentPanes(OWNER, { ...base, order: ['apane_missing'] })).toThrow('not found');

    cp.store.deviceLocked.set(OWNER, true);
    expect(() => panes.setAgentPane(OWNER, undefined, { ...base, kind: 'agent_markdown', content: 'locked' })).toThrow('locked');
  });

  test('idempotency replays and conflicts; HTTP routes and workspace listing work', async () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    const server = createServer(cp, 0, '127.0.0.1');
    const url = `http://127.0.0.1:${server.port}`;
    const headers = { 'x-user-ref': OWNER, 'content-type': 'application/json' };
    try {
      const body = JSON.stringify({ ...base, kind: 'agent_markdown', content: 'hello' });
      const first = await fetch(`${url}/v1/panes/agent`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k1' }, body });
      expect(first.status).toBe(201);
      const replay = await fetch(`${url}/v1/panes/agent`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k1' }, body });
      expect(replay.status).toBe(200);
      const conflict = await fetch(`${url}/v1/panes/agent`, { method: 'POST', headers: { ...headers, 'idempotency-key': 'k1' }, body: JSON.stringify({ ...base, kind: 'agent_markdown', content: 'other' }) });
      expect(conflict.status).toBe(409);
      const list = (await (await fetch(`${url}/v1/panes/agent?thread_kind=bot&thread_ref=${BOT}`, { headers })).json()) as { panes: unknown[] };
      expect(list.panes).toHaveLength(1);
      const ws = await fetch(`${url}/v1/panes/workspace/${BOT}`, { headers });
      expect(ws.status).toBe(200);
      const other = await fetch(`${url}/v1/panes/workspace/${BOT}`, { headers: { ...headers, 'x-user-ref': 'stranger' } });
      expect(other.status).toBe(404);
    } finally {
      server.stop(true);
    }
  });
});

function fakeRun(ref: string, over: Partial<Run>): Run {
  const t = new Date().toISOString();
  return { ref, owner_ref: OWNER, goal_ref: 'g', role: 'lead', status: 'completed', trigger: 'user', idempotency_key: ref, revision: 1, created_at: t, updated_at: t, ...over } as Run;
}

describe('Phase 3: stats rollup and swimlane', () => {
  test('aggregates tokens, cost, runs, success rate, active time and daily series', () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    cp.store.runs.clear();
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    cp.usage.recordUsage(OWNER, { bot_ref: BOT, runtime_kind: 'pa_native', input_tokens: 100, output_tokens: 50, cache_read_tokens: 10, cost_minor: 30, currency: 'USD', cost_state: 'actual', queue_ms: 200, at: iso(now - 3600_000) });
    cp.usage.recordUsage(OWNER, { bot_ref: BOT, runtime_kind: 'codex', input_tokens: 10, output_tokens: 5, at: iso(now - 7200_000) });
    cp.usage.recordUsage(OWNER, { bot_ref: BOT, runtime_kind: 'pa_native', input_tokens: 999, at: iso(now - 40 * 86_400_000) });
    cp.store.runs.set('r_ok', fakeRun('r_ok', { bot_ref: BOT, status: 'completed', created_at: iso(now - 600_000), updated_at: iso(now - 300_000) }));
    cp.store.runs.set('r_bad', fakeRun('r_bad', { bot_ref: BOT, status: 'failed', created_at: iso(now - 200_000), updated_at: iso(now - 100_000) }));
    cp.store.runs.set('r_old', fakeRun('r_old', { bot_ref: BOT, created_at: iso(now - 40 * 86_400_000), updated_at: iso(now - 40 * 86_400_000 + 1000) }));
    cp.store.runs.set('r_other', fakeRun('r_other', { owner_ref: 'stranger', bot_ref: BOT }));

    const out = computeRollup(cp, OWNER, '7d', now);
    expect(out.total.input_tokens).toBe(110);
    expect(out.total.cache_tokens).toBe(10);
    expect(out.total.cost_minor).toBe(30);
    expect(out.total.cost_unknown_entries).toBe(1);
    expect(out.total.runs).toBe(2);
    expect(out.total.success_rate).toBe(0.5);
    expect(out.total.active_ms).toBe(400_000);
    expect(out.total.queue_ms_avg).toBe(200);
    const bot = out.per_bot.find((b) => b.bot_ref === BOT)!;
    expect(bot.runs).toBe(2);
    expect(out.per_runtime.map((r) => r.runtime_kind)).toContain('codex');
    expect(out.daily).toHaveLength(7);
    expect(out.daily.reduce((n, d) => n + d.runs, 0)).toBe(2);
  });

  test('swimlane groups intervals per bot, marks open runs, links todos and bounds the window', () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    cp.store.runs.clear();
    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    cp.store.runs.set('r1', fakeRun('r1', { bot_ref: BOT, created_at: iso(now - 600_000), updated_at: iso(now - 300_000) }));
    cp.store.runs.set('r2', fakeRun('r2', { bot_ref: BOT, status: 'running', created_at: iso(now - 120_000), updated_at: iso(now - 60_000) }));
    cp.store.runs.set('r3', fakeRun('r3', { created_at: iso(now - 10 * 86_400_000), updated_at: iso(now - 10 * 86_400_000 + 1000) }));
    const out = computeSwimlane(cp, OWNER, {}, now);
    const lane = out.lanes.find((l) => l.bot_ref === BOT)!;
    expect(lane.intervals.map((i) => i.run_ref)).toEqual(['r1', 'r2']);
    expect(lane.intervals[1]!.end).toBeNull();
    expect(out.lanes.some((l) => l.bot_ref === 'unassigned')).toBe(false);
    expect(() => computeSwimlane(cp, OWNER, { from: iso(now - 20 * 86_400_000), to: iso(now) }, now)).toThrow('14 days');
    expect(() => computeSwimlane(cp, OWNER, { from: 'nope' }, now)).toThrow('ISO');
  });

  test('HTTP: range-based rollup is served, legacy days-based rollup still falls through', async () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    const server = createServer(cp, 0, '127.0.0.1');
    const url = `http://127.0.0.1:${server.port}`;
    const headers = { 'x-user-ref': OWNER };
    try {
      const mine = (await (await fetch(`${url}/v1/stats/rollup?range=30d`, { headers })).json()) as { schema: string; daily: unknown[] };
      expect(mine.schema).toBe('assistant.usage_rollup.v1');
      expect(mine.daily).toHaveLength(30);
      expect((await fetch(`${url}/v1/stats/rollup?range=1y`, { headers })).status).toBe(400);
      const legacy = (await (await fetch(`${url}/v1/stats/rollup?days=7`, { headers })).json()) as { schema: string };
      expect(legacy.schema).toBe('assistant.stats_rollup.v1');
      expect((await fetch(`${url}/v1/stats/swimlane`, { headers })).status).toBe(200);
    } finally {
      server.stop(true);
    }
  });
});

describe('Phase 3: MCP actions', () => {
  test('pane.set/list/layout, workspace.list and stats actions execute through pa.execute', async () => {
    const cp = createSeededControlPlane(undefined, OWNER);
    const mcp = new PersonalAssistantMcpServer(cp, OWNER);
    const set = await mcp.execute(OWNER, { action: 'pane.set', idempotency_key: 'idem_pane_set_t1', params: { ...base, kind: 'agent_chart', title: '趋势', content: { type: 'bar', series: [{ name: 'a', data: [1, 2] }] } } });
    expect(set.status).toBe('success');
    await expect(mcp.execute(OWNER, { action: 'pane.set', params: { ...base, kind: 'agent_markdown', title: 'x', content: 'x' } })).rejects.toMatchObject({ code: 'idempotency_key_required' });
    const listed = await mcp.execute(OWNER, { action: 'pane.list', params: base });
    expect((listed.data as { panes: unknown[] }).panes).toHaveLength(1);
    const paneId = ((set.data as { pane: { pane_id: string } }).pane).pane_id;
    const laid = await mcp.execute(OWNER, { action: 'pane.layout', idempotency_key: 'idem_pane_layout_t1', params: { ...base, pinned: [paneId] } });
    expect((laid.data as { panes: Array<{ pinned: boolean }> }).panes[0]!.pinned).toBe(true);
    expect((await mcp.execute(OWNER, { action: 'workspace.list', params: { bot_ref: BOT } })).status).toBe('success');
    expect((await mcp.execute(OWNER, { action: 'stats.rollup', params: { range: '7d' } })).status).toBe('success');
    expect((await mcp.execute(OWNER, { action: 'stats.swimlane', params: {} })).status).toBe('success');
  });
});

import { cleanText as cleanTextRobust } from '../src/panes/agent-content.js';
import { test as sanitizerTest, expect as sanitizerExpect } from 'bun:test';

sanitizerTest('cleanText defeats nested tags and reference-style javascript links', () => {
  sanitizerExpect(cleanTextRobust('<<script>script>alert(1)<</script>/script>').text).not.toContain('<script');
  sanitizerExpect(cleanTextRobust('[x]: javascript:alert(1)').text).not.toContain('javascript:');
});
