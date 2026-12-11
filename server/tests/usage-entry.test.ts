import { describe, expect, test } from 'bun:test';
import { computeUsageBoard } from '../src/stats/rollup.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

describe('UsageEntry and usage.reported native projection', () => {
  test('gateway appends a UsageEntry with reservation identity and one native event per turn', async () => {
    const g = gatewayControlPlane();
    try {
      const t = g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      expect((await chat(t.base_url, t.token)).status).toBe(200);
      const entry = g.cp.usage.listUsage('yeisme').entries[0]!;
      expect(entry).toMatchObject({ entry_ref: entry.ref, created_at: entry.at, run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, route_ref: 'route_default', reservation_ref: t.budget.reservation_ref });
      const events = g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported');
      expect(events).toHaveLength(1); expect(events[0]!.source).toBe('native');
      g.cp.runEvents.record('yeisme', { run_id: ACTIVE_RUN, kind: 'usage.reported', source: 'transcript', turn_id: events[0]!.turn_id, tokens: { input: 999, state: 'estimated' } });
      expect(g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported')).toHaveLength(1);
    } finally { g.dispose(); }
  });

  test('board projection is owner-safe and never leaks foreign rows or sensitive content', () => {
    const g = gatewayControlPlane();
    try {
      g.cp.usage.recordUsage('yeisme', { runtime_kind: 'codex', bot_ref: ACTIVE_BOT, cost_state: 'unknown', provider_payload: 'secret payload', raw_prompt: 'private prompt' } as never);
      g.cp.usage.recordUsage('foreign-owner', { runtime_kind: 'codex', bot_ref: 'foreign-bot', cost_state: 'actual', cost_minor: 99, currency: 'CNY' });
      const own = computeUsageBoard(g.cp, 'yeisme', '7d');
      const foreign = computeUsageBoard(g.cp, 'another-owner', '7d');
      expect(own.rows.some((r) => r.bot_ref === 'foreign-bot')).toBe(false);
      expect(JSON.stringify(own)).not.toContain('secret payload');
      expect(JSON.stringify(own)).not.toContain('private prompt');
      expect(foreign.rows).toEqual([]);
      expect(JSON.stringify(foreign)).not.toContain('foreign-bot');
    } finally { g.dispose(); }
  });
});
