import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { PostgresStore } from '../src/persistence.js';
import { StewardService } from '../src/steward/service.js';
import { StewardStore } from '../src/steward/store.js';
import { UsageRoutingService } from '../src/usage/index.js';

const owner = 'yeisme';

describe('assistant.usage_routing.v1', () => {
  test('capabilities declare usage_ledger and route_policies, and defaults route runs', async () => {
    const cp = createSeededControlPlane(new FakeHermesAdapter(), owner);
    cp.usage.ensureDefaultPolicies(owner);
    expect(cp.capabilities(owner).features.usage_ledger).toBe(true);
    expect(cp.capabilities(owner).features.route_policies).toBe(true);

    const matched = cp.usage.matchPolicy(owner, { tags: ['#研究'] });
    expect(matched?.ref).toBe('route_research_tag');
    expect(matched?.target.runtime_kind).toBe('claude_code');

    const g = cp.createGoal(owner, { title: '用量测试', success_criteria: '完成' }, 'ug1');
    const run = await cp.startRun(owner, g, 'lead', 'user', 'ur1', { tags: ['研究'] });
    expect(run.runtime_ref).toBe('rt_claude_code');

    const { entries } = cp.usage.listUsage(owner);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]!.run_ref).toBe(run.ref);
    expect(entries[0]!.cost_state).toBe('unknown');
    expect(entries[0]!.cost_minor).toBeUndefined();
  });

  test('usage ledger drops invalid ttft>latency and keeps unknown without cost_minor', () => {
    const svc = new UsageRoutingService();
    const badPerf = svc.recordUsage(owner, {
      runtime_kind: 'pa_native',
      cost_state: 'unknown',
      cost_minor: 500,
      currency: 'CNY',
      ttft_ms: 900,
      latency_ms: 300,
      outcome: 'ok',
    });
    expect(badPerf.cost_minor).toBeUndefined();
    expect(badPerf.ttft_ms).toBeUndefined();
    expect(badPerf.latency_ms).toBeUndefined();
  });

  test('route policy PATCH, atomic reorder conflict, and PGlite persistence roundtrip', async () => {
    const opened = await createPgliteAssistantDb('memory://');
    const store = await PostgresStore.open(opened.db, owner);
    const cp = createSeededControlPlane(new FakeHermesAdapter(), owner);
    cp.store = store;
    await cp.usage.attach(opened.db, owner);
    cp.usage.ensureDefaultPolicies(owner);
    await cp.usage.settle();

    const server = createServer(cp, 0);
    const base = `http://127.0.0.1:${server.port}`;
    const headers = { 'content-type': 'application/json', 'x-user-ref': owner };

    try {
      const list1 = await (await fetch(`${base}/v1/route-policies`, { headers })).json() as { policies: Array<{ ref: string; priority: number; revision: number }> };
      expect(list1.policies.length).toBeGreaterThanOrEqual(3);

      const first = list1.policies[0]!;
      const patchOk = await fetch(`${base}/v1/route-policies/${first.ref}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': String(first.revision) },
        body: JSON.stringify({ state: 'paused' }),
      });
      expect(patchOk.status).toBe(200);

      // Stale revision -> 409
      const patchStale = await fetch(`${base}/v1/route-policies/${first.ref}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': String(first.revision) },
        body: JSON.stringify({ state: 'active' }),
      });
      expect(patchStale.status).toBe(409);

      // Atomic reorder: stale item aborts entire reorder
      const second = list1.policies[1]!;
      const badOrder = await fetch(`${base}/v1/route-policies/reorder`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ order: [{ ref: second.ref, revision: second.revision }, { ref: first.ref, revision: first.revision }] }),
      });
      expect(badOrder.status).toBe(409);

      // Valid reorder
      const goodOrder = await fetch(`${base}/v1/route-policies/reorder`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ order: [{ ref: second.ref, revision: second.revision }, { ref: first.ref, revision: first.revision + 1 }] }),
      });
      expect(goodOrder.status).toBe(200);
      const reordered = (await goodOrder.json()) as { policies: Array<{ ref: string; priority: number }> };
      expect(reordered.policies[0]!.ref).toBe(second.ref);
      expect(reordered.policies[0]!.priority).toBe(10);

      // Steward LLM call records usage entry
      const stewardStore = new StewardStore();
      const steward = new StewardService(cp, {
        store: stewardStore,
        fetchImpl: (async () =>
          Response.json({
            choices: [{ message: { content: '在的' } }],
            usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
          })) as unknown as typeof fetch,
      });
      steward.updateSettings(owner, { base_url: 'http://127.0.0.1:4000/v1', model: 'gpt-4o-mini', api_key: 'sk-test-1234', enabled: true }, 0);
      const testConn = await steward.testConnection(owner);
      expect(testConn.ok).toBe(true);

      await cp.usage.settle();
      const usageRes = await (await fetch(`${base}/v1/usage`, { headers })).json() as { entries: Array<{ model_ref?: string; input_tokens?: number }> };
      expect(usageRes.entries.some((e) => e.model_ref === 'gpt-4o-mini' && e.input_tokens === 12)).toBe(true);

      // Reload into a fresh UsageRoutingService from same PGlite DB
      const reloaded = new UsageRoutingService();
      await reloaded.attach(opened.db, owner);
      expect(reloaded.listPolicies(owner).policies[0]!.ref).toBe(second.ref);
      expect(reloaded.listUsage(owner).entries.some((e) => e.model_ref === 'gpt-4o-mini')).toBe(true);
    } finally {
      server.stop(true);
      await opened.close();
    }
  });
});
