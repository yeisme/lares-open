import { describe, expect, test } from 'bun:test';
import { ModelGateway, type GatewayHost } from '../src/gateway/model-gateway.js';
import { GatewayBudgetLedger } from '../src/gateway/budget.js';
import { UsageRoutingService, type UsageEntry } from '../src/usage/index.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

/** Contract-level ports used by the control plane; this fake never contacts a paid provider. */
interface ModelGatewayPort { launch(owner: string, input: { run_ref: string; bot_ref: string; runtime_kind: string; route_ref: string; wire: string }): { token: string; base_url: string }; revoke(owner: string, tokenRef: string): unknown; }
interface BudgetLedgerPort { reserve(owner: string, runRef: string, botRef: string, estimate: number, limit: { limit_minor: number; currency: string }): unknown; settleCall(ref: string, estimate: number, cost?: number): void; release(ref: string): void; }
interface UsageRepositoryPort { recordUsage(owner: string, input: { runtime_kind: string; cost_state?: string }): UsageEntry; listUsage(owner: string): { entries: UsageEntry[] }; }

describe('model governance ports and fake upstream', () => {
  test('gateway port issues a scoped capability and the fake upstream is the only egress', async () => {
    const g = gatewayControlPlane();
    try {
      const port: ModelGatewayPort = g.cp.gateway;
      const token = port.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      expect(token.base_url).toMatch(/^http:\/\/127\.0\.0\.1:/);
      expect((await chat(token.base_url, token.token)).status).toBe(200);
      expect(g.upstream.seen).toHaveLength(1);
      expect(g.upstream.seen[0]!.headers.authorization).toContain('sk-fake');
      port.revoke('yeisme', (g.cp.gateway.listTokens('yeisme')[0] as { token_ref: string }).token_ref);
    } finally { g.dispose(); }
  });

  test('budget port reserves before forwarding, settles known cost, and releases remainder', () => {
    const ledger: BudgetLedgerPort = new GatewayBudgetLedger();
    const r = ledger.reserve('owner', 'run', 'bot', 100, { limit_minor: 500, currency: 'CNY' }) as { reservation_ref: string };
    expect(r.reservation_ref).toMatch(/^rsv_/);
    ledger.settleCall(r.reservation_ref, 20, 7);
    ledger.release(r.reservation_ref);
    expect((ledger as GatewayBudgetLedger).get(r.reservation_ref)).toMatchObject({ state: 'released', spent_minor: 7, held_unknown_minor: 0 });
  });

  test('usage repository port appends owner-scoped sanitized entries and projects snapshots', () => {
    const usage: UsageRepositoryPort = new UsageRoutingService();
    const entry = usage.recordUsage('owner-a', { runtime_kind: 'codex', cost_state: 'unknown' });
    expect(entry.entry_ref).toBe(entry.ref);
    expect(entry.created_at).toBe(entry.at);
    expect(usage.listUsage('owner-a').entries).toHaveLength(1);
    expect(usage.listUsage('owner-b').entries).toHaveLength(0);
  });

  test('ModelGateway host port requires all control-plane callbacks', () => {
    const host: GatewayHost = {
      runActive: () => true, killSwitchEngaged: () => false, budgetLimit: () => ({ limit_minor: 1, currency: 'CNY' }),
      recordUsage: () => {}, recordRunEvent: () => {}, audit: () => {},
    };
    expect(new ModelGateway({ host })).toBeInstanceOf(ModelGateway);
  });
});
