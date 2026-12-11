import { describe, expect, test } from 'bun:test';
import { GatewayBudgetLedger } from '../src/gateway/budget.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const limit = { limit_minor: 1000, currency: 'CNY' };
describe('gateway unknown-cost contract', () => {
  test('actual and estimated costs settle as known, while unknown is not silently zeroed', () => {
    const l = new GatewayBudgetLedger();
    const r = l.reserve('o', 'run', 'bot', 200, limit)!;
    l.reserveCall(r.reservation_ref, 10, limit); l.settleCall(r.reservation_ref, 10, 4);
    l.reserveCall(r.reservation_ref, 20, limit); l.settleCall(r.reservation_ref, 20, 6);
    l.reserveCall(r.reservation_ref, 30, limit); l.settleCall(r.reservation_ref, 30, undefined);
    expect(l.get(r.reservation_ref)).toMatchObject({ spent_minor: 10, held_unknown_minor: 30, inflight_minor: 0 });
    expect(l.remaining('o', 'bot', limit)).toBe(1000 - 200);
    expect(l.reconcile(r.reservation_ref)).toMatchObject({ held_unknown_minor: 30 });
    expect(l.reconcile(r.reservation_ref, 8)).toMatchObject({ spent_minor: 18, held_unknown_minor: 0 });
  });

  test('unknown upstream usage remains held through Run release until explicit reconcile', async () => {
    const g = gatewayControlPlane();
    try {
      const t = g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      g.upstream.setMode('no_usage');
      expect((await chat(t.base_url, t.token)).status).toBe(200);
      const entry = g.cp.usage.listUsage('yeisme').entries.find((e) => e.run_ref === ACTIVE_RUN)!;
      expect(entry.cost_state).toBe('unknown');
      expect(entry.cost_minor).toBeUndefined();
      const run = g.cp.store.runs.get(ACTIVE_RUN)!; run.status = 'cancelled';
      g.cp.store.emit('run.updated', run.ref, { run_ref: run.ref, owner_ref: 'yeisme' }, { status: 'cancelled' }, run.revision + 1);
      const held = g.cp.gateway.budget.get(t.budget.reservation_ref)!;
      expect(held.state).toBe('released');
      expect(held.held_unknown_minor).toBeGreaterThan(0);
      expect(g.cp.gateway.budget.reservedFor('yeisme', { run_ref: ACTIVE_RUN })).toBe(held.held_unknown_minor);
      g.cp.gateway.budget.reconcile(t.budget.reservation_ref, 1);
      expect(g.cp.gateway.budget.reservedFor('yeisme', { run_ref: ACTIVE_RUN })).toBe(0);
    } finally { g.dispose(); }
  });
});
