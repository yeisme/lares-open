import { describe, expect, test } from 'bun:test';
import { GATEWAY_TOKEN_SCHEMA, GATEWAY_TTL_DEFAULT_S, GATEWAY_TTL_MAX_S } from '../src/gateway/model-gateway.js';
import { computeUsageBoard } from '../src/stats/rollup.js';
import type { UsageEntry } from '../src/usage/index.js';
import { gatewayControlPlane, ACTIVE_BOT, ACTIVE_RUN } from './gateway-fixture.js';

describe('model governance named contracts', () => {
  test('gateway token public schema is scoped, short-lived, and revocation is observable without plaintext', () => {
    const g = gatewayControlPlane();
    try {
      const t = g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat' });
      expect(t.schema).toBe(GATEWAY_TOKEN_SCHEMA);
      expect(Object.keys(t).sort()).toEqual(['base_url', 'budget', 'expires_at', 'schema', 'scope', 'token', 'token_ref']);
      expect(Object.keys(t.scope).sort()).toEqual(['bot_ref', 'models', 'route_ref', 'run_ref']);
      expect(t.token).toMatch(/^lgw_[A-Za-z0-9_-]{43}$/);
      expect(Date.parse(t.expires_at) - Date.now()).toBeGreaterThan(GATEWAY_TTL_DEFAULT_S * 1000 - 20_000);
      expect(Date.parse(g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat', ttl_s: 99999 }).expires_at) - Date.now()).toBeLessThanOrEqual(GATEWAY_TTL_MAX_S * 1000);
      expect(JSON.stringify(g.cp.gateway.listTokens('yeisme'))).not.toContain(t.token);
      const revoked = g.cp.gateway.revoke('yeisme', t.token_ref, 'cancel');
      expect(revoked?.state).toBe('revoked');
      expect(revoked?.revoked_at).toBeTruthy();
    } finally { g.dispose(); }
  });

  test('UsageEntry has required identity/time/ownership/runtime/cost fields and strips sensitive input', () => {
    const g = gatewayControlPlane();
    try {
      const entry = g.cp.usage.recordUsage('yeisme', {
        runtime_kind: 'codex', run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, provider_ref: 'provider-safe', model_ref: 'model-safe', route_ref: 'route_default',
        reservation_ref: 'rsv_safe', cost_state: 'unknown',
        provider_payload: 'must-not-persist', raw_prompt: 'must-not-persist', raw_key: 'must-not-persist', upstream_url: 'https://user:pass@provider.invalid/v1',
      } as never);
      const required: (keyof UsageEntry)[] = ['entry_ref', 'owner_ref', 'created_at', 'run_ref', 'bot_ref', 'runtime_kind', 'route_ref', 'cost_state'];
      for (const key of required) expect(entry[key]).toBeTruthy();
      expect(entry.cost_state).toBe('unknown');
      const text = JSON.stringify(entry);
      for (const secret of ['must-not-persist', 'user:pass', 'provider.invalid']) expect(text).not.toContain(secret);
      expect(entry.cost_minor).toBeUndefined();
    } finally { g.dispose(); }
  });

  test('usage board shape is local bot-by-day and never includes sensitive provider fields', () => {
    const g = gatewayControlPlane();
    try {
      g.cp.usage.recordUsage('yeisme', { runtime_kind: 'codex', bot_ref: ACTIVE_BOT, cost_state: 'unknown', raw_prompt: 'private prompt', provider_payload: { secret: 'payload' } } as never);
      const board = computeUsageBoard(g.cp, 'yeisme', '7d');
      expect(board.schema).toBe('assistant.usage_board.v1');
      expect(Object.keys(board).sort()).toEqual(['currency', 'generated_at', 'range', 'rows', 'schema', 'since']);
      for (const row of board.rows) {
        expect(Object.keys(row).sort()).toEqual(['avg_duration_ms', 'bot_ref', 'completed', 'cost_minor', 'cost_unknown_entries', 'day', 'denied', 'failed', 'runs', 'success_rate', 'tokens']);
        expect(Object.keys(row.tokens).sort()).toEqual(['input', 'output', 'unknown_entries']);
        expect(JSON.stringify(row)).not.toMatch(/private prompt|payload|upstream|authorization|Bearer|sk-/i);
      }
    } finally { g.dispose(); }
  });
});
