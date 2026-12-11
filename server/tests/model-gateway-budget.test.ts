import { describe, expect, test } from 'bun:test';
import { GatewayBudgetLedger } from '../src/gateway/budget.js';
import { parseUpstreamUsage } from '../src/gateway/usage-parse.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const limit = { limit_minor: 1000, currency: 'CNY' };

describe('gateway budget reserve / settle / release', () => {
  test('ledger: per-call reserve grows the run reservation; actual settles release the difference; unknown stays held until reconcile', () => {
    const l = new GatewayBudgetLedger();
    const r = l.reserve('o', 'run_1', 'bot_1', 200, limit)!;
    expect(l.remaining('o', 'bot_1', limit)).toBe(800);
    expect(l.reserveCall(r.reservation_ref, 150, limit)).toBe(true);
    expect(l.reserveCall(r.reservation_ref, 150, limit)).toBe(true); // grows by 100
    expect(l.get(r.reservation_ref)!.reserved_minor).toBe(300);
    l.settleCall(r.reservation_ref, 150, 40); // actual
    l.settleCall(r.reservation_ref, 150, undefined); // unknown
    expect(l.get(r.reservation_ref)).toMatchObject({ spent_minor: 40, held_unknown_minor: 150, inflight_minor: 0 });
    l.release(r.reservation_ref);
    // released: only spent + held stay committed; unknown is not shown as 0
    expect(l.remaining('o', 'bot_1', limit)).toBe(1000 - 190);
    expect(l.reservedFor('o', { run_ref: 'run_1' })).toBe(150);
    l.reconcile(r.reservation_ref, 30);
    expect(l.remaining('o', 'bot_1', limit)).toBe(1000 - 70);
    expect(l.reservedFor('o', { run_ref: 'run_1' })).toBe(0);
    // pool exhausted: launch and per-call both refuse
    expect(l.reserve('o', 'run_2', 'bot_1', 2000, limit)).toBeUndefined();
    const r3 = l.reserve('o', 'run_3', 'bot_1', 900, limit)!;
    expect(l.reserveCall(r3.reservation_ref, 950, limit)).toBe(false);
  });

  test('usage parse: chat / responses / anthropic JSON and SSE; missing usage is undefined, never 0', () => {
    expect(parseUpstreamUsage('{"usage":{"prompt_tokens":5,"completion_tokens":2}}', 'application/json')).toEqual({ input: 5, output: 2 });
    expect(parseUpstreamUsage('{"usage":{"input_tokens":7,"output_tokens":3,"output_tokens_details":{"reasoning_tokens":1}}}', 'application/json')).toEqual({ input: 7, output: 3, reasoning: 1 });
    const anth = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":9}}}\n\nevent: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":4}}\n\n';
    expect(parseUpstreamUsage(anth, 'text/event-stream')).toEqual({ input: 9, output: 4 });
    expect(parseUpstreamUsage('{"id":"x"}', 'application/json')).toBeUndefined();
    expect(parseUpstreamUsage('not json', 'application/json')).toBeUndefined();
  });

  test('end-to-end: settle writes UsageEntry + usage.reported{source:native}; unknown keeps the reservation; Run terminal releases; queue projection is same-source', async () => {
    const g = gatewayControlPlane();
    try {
      const t = g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      expect(g.cp.queueSummary('yeisme').model_budget_reserved_minor).toBe(200);

      expect((await chat(t.base_url, t.token)).status).toBe(200); // 120 in / 30 out -> 12 + 6 = 18
      g.upstream.setMode('sse');
      const sse = await chat(t.base_url, t.token, { model: 'deepseek-chat', stream: true, messages: [] });
      expect(sse.headers.get('content-type')).toContain('text/event-stream');
      expect(await sse.text()).toContain('[DONE]');
      g.upstream.setMode('no_usage');
      expect((await chat(t.base_url, t.token)).status).toBe(200);

      const entries = g.cp.usage.listUsage('yeisme').entries.filter((e) => e.run_ref === ACTIVE_RUN);
      expect(entries).toHaveLength(3);
      const byTokens = entries.find((e) => e.input_tokens === 120)!;
      expect(byTokens).toMatchObject({ bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', model_ref: 'deepseek-chat', output_tokens: 30, cost_minor: 18, cost_state: 'estimated', outcome: 'ok', currency: 'CNY' });
      expect(typeof byTokens.latency_ms).toBe('number');
      expect(entries.find((e) => e.input_tokens === 30)!.stream).toBe(true);
      const unknown = entries.find((e) => e.input_tokens === undefined)!;
      expect(unknown).toMatchObject({ cost_state: 'unknown', outcome: 'unknown' });
      expect(unknown.cost_minor).toBeUndefined();

      const ev = g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported');
      expect(ev).toHaveLength(3);
      expect(ev.every((e) => e.source === 'native')).toBe(true);
      expect(ev.filter((e) => e.tokens?.state === 'actual').map((e) => e.tokens?.input).sort()).toEqual([120, 30]);
      expect(ev.filter((e) => e.tokens?.state === 'unknown')).toHaveLength(1);

      const rsv = g.cp.gateway.budget.get(t.budget.reservation_ref)!;
      expect(rsv.spent_minor).toBe(18 + 4); // sse: 30*0.1 + 2*0.2 = 3.4 -> 4
      expect(rsv.held_unknown_minor).toBe(20);

      const run = g.cp.store.runs.get(ACTIVE_RUN)!;
      run.status = 'cancelled';
      g.cp.store.emit('run.updated', run.ref, { run_ref: run.ref, owner_ref: 'yeisme' }, { status: 'cancelled' }, run.revision + 1);
      const released = g.cp.gateway.budget.get(t.budget.reservation_ref)!;
      expect(released.state).toBe('released');
      expect(released.reserved_minor).toBe(22 + 20);
      expect(g.cp.gateway.budget.reservedFor('yeisme', { run_ref: ACTIVE_RUN })).toBe(20);
    } finally {
      g.dispose();
    }
  });

  test('replaying the same turn never double counts: one usage.reported per gateway call', async () => {
    const g = gatewayControlPlane();
    try {
      const t = g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      await chat(t.base_url, t.token);
      const [ev] = g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported');
      // A transcript slow flush of the same call cannot add a second row or downgrade the native actual.
      g.cp.runEvents.record('yeisme', { run_id: ACTIVE_RUN, kind: 'usage.reported', source: 'transcript', turn_id: ev!.turn_id!, tokens: { input: 999, state: 'estimated' } });
      const after = g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported');
      expect(after).toHaveLength(1);
      expect(after[0]!.tokens).toEqual({ input: 120, output: 30, state: 'actual' });
    } finally {
      g.dispose();
    }
  });
});
