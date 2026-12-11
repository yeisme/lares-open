import { describe, expect, test } from 'bun:test';
import { ACTIVE_BOT, ACTIVE_RUN, chat, FAKE_UPSTREAM_KEY, gatewayControlPlane } from './gateway-fixture.js';

type ErrBody = { error: { code: string; message: string; retryable: boolean; recovery: string } };
const bodies: string[] = [];
async function expectDeny(res: Response, status: number, code: string) {
  const text = await res.text();
  bodies.push(text);
  expect(res.status).toBe(status);
  const body = JSON.parse(text) as ErrBody;
  expect(body.error.code).toBe(code);
  expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'recovery', 'retryable']);
  return body;
}

type G = ReturnType<typeof gatewayControlPlane>;
const launch = (g: G, extra: Record<string, unknown> = {}) =>
  g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat', ...extra });
const usageEvents = (g: G) => g.cp.runEvents.list('yeisme', new Set([ACTIVE_RUN])).filter((e) => e.kind === 'usage.reported');

describe('ModelGateway deny codes (checked in design 2.3 order)', () => {
  test('1 non_loopback_origin: remote socket or Host header not loopback, checked before the token', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      const req = (host: string, auth = true) => new Request(`${t.base_url}/chat/completions`, { method: 'POST', headers: { host, ...(auth ? { authorization: `Bearer ${t.token}` } : {}) }, body: '{}' });
      await expectDeny(await g.cp.gateway.handle(req('127.0.0.1'), '10.0.0.5'), 403, 'non_loopback_origin');
      await expectDeny(await g.cp.gateway.handle(req('evil.example'), '127.0.0.1'), 403, 'non_loopback_origin');
      await expectDeny(await g.cp.gateway.handle(req('evil.example', false), '192.168.1.2'), 403, 'non_loopback_origin');
      expect(usageEvents(g)).toHaveLength(0);
    } finally {
      g.dispose();
    }
  });

  test('2 gateway_token_invalid: missing, foreign or non-lgw token; security audit only', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      await expectDeny(await chat(t.base_url, ''), 401, 'gateway_token_invalid');
      await expectDeny(await chat(t.base_url, `lgw_${'A'.repeat(43)}`), 401, 'gateway_token_invalid');
      await expectDeny(await chat(t.base_url, FAKE_UPSTREAM_KEY), 401, 'gateway_token_invalid');
      // invalid token wins over an engaged kill switch
      g.cp.store.killSwitches.runtime = true;
      await expectDeny(await chat(t.base_url, 'lgw_nope'), 401, 'gateway_token_invalid');
      expect(usageEvents(g)).toHaveLength(0);
      expect(g.cp.store.events.some((e) => e.event_type === 'gateway.denied' && e.data.detail && (e.data.detail as { code: string }).code === 'gateway_token_invalid')).toBe(true);
    } finally {
      g.dispose();
    }
  });

  test('3 token_expired: revoked or Run terminal', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      g.cp.gateway.revoke('yeisme', t.token_ref);
      await expectDeny(await chat(t.base_url, t.token), 401, 'token_expired');
      expect(usageEvents(g)).toHaveLength(0);
    } finally {
      g.dispose();
    }
  });

  test('4 bot_not_authorized: model outside scope or bot outside route.bots; writes usage.reported denied', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      await expectDeny(await chat(t.base_url, t.token, { model: 'gpt-unlisted', messages: [] }), 403, 'bot_not_authorized');
      const g2 = gatewayControlPlane('yeisme', { bots: ['bot_someone_else'] });
      try {
        const t2 = launch(g2);
        await expectDeny(await chat(t2.base_url, t2.token), 403, 'bot_not_authorized');
      } finally {
        g2.dispose();
      }
      const ev = usageEvents(g);
      expect(ev).toHaveLength(1);
      expect(ev[0]!.status).toBe('denied');
      expect(ev[0]!.source).toBe('native');
      expect(ev[0]!.tokens).toEqual({ state: 'unknown' });
    } finally {
      g.dispose();
    }
  });

  test('5 kill_switch_engaged: runtime or writer switch; checked before budget', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      g.cp.store.killSwitches.writer = true;
      process.env.LARES_GATEWAY_BOT_DAILY_MINOR = '0';
      try {
        const body = await expectDeny(await chat(t.base_url, t.token), 503, 'kill_switch_engaged');
        expect(body.error.retryable).toBe(true);
        expect(body.error.recovery).toBe('none');
      } finally {
        delete process.env.LARES_GATEWAY_BOT_DAILY_MINOR;
      }
      expect(usageEvents(g)[0]!.status).toBe('denied');
    } finally {
      g.dispose();
    }
  });

  test('6 budget_exhausted: 402 with recovery ask_owner', async () => {
    const g = gatewayControlPlane('yeisme', { call_reserve_minor: 500 });
    try {
      const t = launch(g);
      process.env.LARES_GATEWAY_BOT_DAILY_MINOR = '300';
      try {
        const body = await expectDeny(await chat(t.base_url, t.token), 402, 'budget_exhausted');
        expect(body.error.recovery).toBe('ask_owner');
      } finally {
        delete process.env.LARES_GATEWAY_BOT_DAILY_MINOR;
      }
      expect(usageEvents(g)[0]!.status).toBe('denied');
      expect(g.upstream.seen).toHaveLength(0);
    } finally {
      g.dispose();
    }
  });

  test('7 route_not_configured: no route, wire not on route, or real key missing; usage.reported error, reservation returned', async () => {
    const g = gatewayControlPlane();
    try {
      const unknownRoute = launch(g, { route_ref: 'route_missing' });
      await expectDeny(await chat(unknownRoute.base_url, unknownRoute.token), 503, 'route_not_configured');
      const t = launch(g);
      const credRef = (g.cp.gateway as unknown as { routes: Map<string, { credential_ref?: string }> }).routes.get('route_default')!.credential_ref!;
      g.cp.gateway.credentials.revoke(credRef);
      await expectDeny(await chat(t.base_url, t.token), 503, 'route_not_configured');
      const ev = usageEvents(g);
      expect(ev.every((e) => e.status === 'error')).toBe(true);
      expect(g.cp.gateway.budget.get(t.budget.reservation_ref)!.inflight_minor).toBe(0);
      expect(g.upstream.seen).toHaveLength(0);
    } finally {
      g.dispose();
    }
  });

  test('upstream errors are not echoed; no deny or error body carries a key fragment or upstream URL', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      g.upstream.setMode('error');
      await expectDeny(await chat(t.base_url, t.token), 502, 'upstream_error');
      const all = bodies.join('\n');
      for (const banned of [FAKE_UPSTREAM_KEY, FAKE_UPSTREAM_KEY.slice(0, 12), 'sk-', 'fake-upstream.test', 'internal.upstream', 'boom', t.token, 'lgw_']) {
        expect(all).not.toContain(banned);
      }
      expect(bodies.length).toBeGreaterThanOrEqual(12);
    } finally {
      g.dispose();
    }
  });
});
