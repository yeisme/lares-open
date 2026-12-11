import { describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { createServer } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { computeUsageBoard, usageBoardCsv } from '../src/stats/rollup.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const OWNER = 'yeisme';
const today = () => new Date().toISOString().slice(0, 10);
type Board = ReturnType<typeof computeUsageBoard>;
type Row = Board['rows'][number];
const strip = (b: Record<string, unknown>) => {
  const { generated_at: _g, since: _s, ...rest } = b;
  return rest;
};

/** 一次真实的（本地假上游）成功调用 + kill switch 拒绝 + 预算拒绝 + 手工 unknown 成本条目 */
async function seededBoard() {
  const g = gatewayControlPlane(OWNER, { call_reserve_minor: 500 });
  const t = g.cp.gateway.launch(OWNER, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
  expect((await chat(t.base_url, t.token)).status).toBe(200);
  g.cp.store.killSwitches.runtime = true;
  expect((await chat(t.base_url, t.token)).status).toBe(503);
  g.cp.store.killSwitches.runtime = false;
  process.env.LARES_GATEWAY_BOT_DAILY_MINOR = '300';
  try {
    expect((await chat(t.base_url, t.token)).status).toBe(402);
  } finally {
    delete process.env.LARES_GATEWAY_BOT_DAILY_MINOR;
  }
  g.cp.usage.recordUsage(OWNER, { bot_ref: ACTIVE_BOT, runtime_kind: 'codex', input_tokens: 10, output_tokens: 5, cost_state: 'unknown' });
  g.cp.usage.recordUsage(OWNER, { bot_ref: 'bot_board_only', runtime_kind: 'codex', cost_state: 'unknown' });
  return g;
}

/** 拦截 fetch：看板路径上的任何非 loopback 请求都会被记录并失败 */
async function withFetchGuard<T>(fn: () => Promise<T>): Promise<{ out: T; nonLoopback: string[] }> {
  const original = globalThis.fetch;
  const nonLoopback: string[] = [];
  globalThis.fetch = Object.assign((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
      nonLoopback.push(u.origin);
      return Promise.reject(new Error('non-loopback fetch blocked'));
    }
    return original(input, init);
  }, original);
  try {
    return { out: await fn(), nonLoopback };
  } finally {
    globalThis.fetch = original;
  }
}

describe('usage board (assistant.usage_board.v1)', () => {
  test('bot × day rows: unknown cost excluded from cost_minor, denials by code, success_rate null without terminal runs', async () => {
    const g = await seededBoard();
    try {
      const board = computeUsageBoard(g.cp, OWNER, '7d');
      expect(board.schema).toBe('assistant.usage_board.v1');
      const row = board.rows.find((r) => r.bot_ref === ACTIVE_BOT && r.day === today())!;
      expect(row).toBeTruthy();
      expect(row.denied).toMatchObject({ kill_switch_engaged: 1, budget_exhausted: 1 });
      expect(row.cost_unknown_entries).toBeGreaterThanOrEqual(1);
      // 只有 actual/estimated 成本计入 cost_minor：等于该 Bot 已知成本之和
      const known = g.cp.usage.listUsage(OWNER).entries
        .filter((e) => e.bot_ref === ACTIVE_BOT && e.at.slice(0, 10) === today() && e.cost_state !== 'unknown' && e.cost_minor !== undefined)
        .reduce((n, e) => n + e.cost_minor!, 0);
      expect(known).toBeGreaterThan(0);
      expect(row.cost_minor).toBe(known);
      expect(row.tokens.input).toBeGreaterThanOrEqual(120 + 10);

      const only = board.rows.find((r) => r.bot_ref === 'bot_board_only')!;
      expect(only).toMatchObject({ runs: 0, success_rate: null, avg_duration_ms: null, cost_minor: 0, cost_unknown_entries: 1, tokens: { input: 0, output: 0, unknown_entries: 1 } });
    } finally {
      g.dispose();
    }
  });

  test('CSV export: header, one line per row, denial columns, formula-safe cells', async () => {
    const g = await seededBoard();
    try {
      const board = computeUsageBoard(g.cp, OWNER, '7d');
      const csv = usageBoardCsv(board).trimEnd().split('\n');
      expect(csv[0]).toStartWith('bot_ref,day,runs,completed,failed,success_rate,avg_duration_ms,tokens_input,tokens_output,tokens_unknown_entries,cost_minor,cost_unknown_entries');
      expect(csv[0]).toContain('denied_budget_exhausted');
      expect(csv[0]).toContain('denied_kill_switch_engaged');
      expect(csv).toHaveLength(board.rows.length + 1);
      const evil: Board = { ...board, rows: [{ ...(board.rows[0] as Row), bot_ref: '=HYPERLINK("x")' }] };
      expect(usageBoardCsv(evil).split('\n')[1]).toStartWith(`"'=HYPERLINK(""x"")"`);
    } finally {
      g.dispose();
    }
  });

  test('HTTP json/csv, CLI `stats board` and MCP stats.board share one source; no non-loopback request', async () => {
    const g = await seededBoard();
    const srv = createServer(g.cp, 0, '127.0.0.1');
    try {
      const base = `http://127.0.0.1:${srv.port}/v1/stats/usage-board`;
      const { out, nonLoopback } = await withFetchGuard(async () => {
        const jsonRes = await fetch(`${base}?range=7d`, { headers: { 'x-user-ref': OWNER } });
        const csvRes = await fetch(`${base}?range=7d&format=csv`, { headers: { 'x-user-ref': OWNER } });
        const badRes = await fetch(`${base}?range=7d&format=xml`, { headers: { 'x-user-ref': OWNER } });
        const badRange = await fetch(`${base}?range=90d`, { headers: { 'x-user-ref': OWNER } });
        const cli = await executeCliArgs(['stats', 'board', '--range', '7d', '--json'], g.cp, OWNER);
        const mcp = await new PersonalAssistantMcpServer(g.cp, OWNER).execute(OWNER, { action: 'stats.board', params: { range: '7d' } });
        return { jsonRes, csvRes, badRes, badRange, http: (await jsonRes.json()) as Board, csv: await csvRes.text(), cli, mcp };
      });
      expect(nonLoopback).toEqual([]);
      expect(out.jsonRes.status).toBe(200);
      expect(out.csvRes.status).toBe(200);
      expect(out.csvRes.headers.get('content-type')).toContain('text/csv');
      expect(out.badRes.status).toBe(400);
      expect(out.badRange.status).toBe(400);
      expect(out.cli.exitCode).toBe(0);
      expect(out.mcp.status).toBe('success');
      const cliBoard = (JSON.parse(out.cli.stdout) as { data: { data: Board } }).data.data; // 通用 catalog 桥：envelope.data = MCP execute 结果
      const mcpBoard = out.mcp.data as Board;
      expect(strip(cliBoard)).toEqual(strip(out.http));
      expect(strip(mcpBoard)).toEqual(strip(out.http));
      expect(out.csv).toBe(usageBoardCsv(out.http));
      expect(g.cp.store.events.some((e) => e.event_type === 'stats.usage_board.read')).toBe(true);
    } finally {
      srv.stop(true);
      g.dispose();
    }
  });
});
