import { describe, expect, test } from 'bun:test';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

const launch = (g: ReturnType<typeof gatewayControlPlane>, extra: Record<string, unknown> = {}) => g.cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat', ...extra });

describe('gateway lifecycle contract', () => {
  test('route and model scopes deny before upstream and kill switch denies before budget', async () => {
    const g = gatewayControlPlane('yeisme', { bots: ['bot_other'] });
    try {
      const t = launch(g);
      const modelDenied = await chat(t.base_url, t.token);
      expect(modelDenied.status).toBe(403);
      expect(((await modelDenied.json()) as { error: { code: string } }).error.code).toBe('bot_not_authorized');
      expect(g.upstream.seen).toHaveLength(0);
      const g2 = gatewayControlPlane();
      try {
        const t2 = launch(g2);
        g2.cp.store.killSwitches.runtime = true;
        const killed = await chat(t2.base_url, t2.token);
        expect(killed.status).toBe(503);
        expect(((await killed.json()) as { error: { code: string } }).error.code).toBe('kill_switch_engaged');
        expect(g2.upstream.seen).toHaveLength(0);
      } finally { g2.dispose(); }
    } finally { g.dispose(); }
  });

  test('Run terminal revokes every token and releases reservation', () => {
    const g = gatewayControlPlane();
    try {
      const t1 = launch(g); const t2 = launch(g);
      expect(g.cp.gateway.hasLiveTokens(ACTIVE_RUN)).toBe(true);
      const run = g.cp.store.runs.get(ACTIVE_RUN)!;
      run.status = 'failed';
      g.cp.store.emit('run.updated', run.ref, { run_ref: run.ref, owner_ref: 'yeisme' }, { status: 'failed' }, run.revision + 1);
      expect(g.cp.gateway.hasLiveTokens(ACTIVE_RUN)).toBe(false);
      expect(g.cp.gateway.listTokens('yeisme').filter((t) => [t1.token_ref, t2.token_ref].includes(t.token_ref)).every((t) => t.state === 'revoked')).toBe(true);
      expect(g.cp.gateway.budget.get(t1.budget.reservation_ref)?.state).toBe('released');
    } finally { g.dispose(); }
  });

  test('explicit cancel path revokes token even when Run enters reconcile_required', async () => {
    const g = gatewayControlPlane();
    try {
      const t = launch(g);
      const stopped = await g.cp.stopRun('yeisme', ACTIVE_RUN);
      expect(stopped).toBeTruthy();
      expect(['cancelled', 'reconcile_required', 'failed']).toContain(stopped!.status);
      expect(g.cp.gateway.listTokens('yeisme').find((x) => x.token_ref === t.token_ref)?.state).toBe('revoked');
      expect((await chat(t.base_url, t.token)).status).toBe(401);
    } finally { g.dispose(); }
  });
});
