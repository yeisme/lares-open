import { afterAll, describe, expect, test } from 'bun:test';
import { EcosystemDelegatorHub } from '../../src/ecosystem/index.js';
import { bridgeTasteRuleToPinax, executeGroundedSocialTurn } from '../../src/social/runtime-bridge.js';
import { StewardService } from '../../src/steward/service.js';
import { StewardStore } from '../../src/steward/store.js';
import { boot } from './harness.js';

describe('Wave 1 Backend: Grounded Steward LLM Turn, Unknown Fencing, SSE Events, Pinax Bridge & V3 Eval', () => {
  const t = boot('yeisme');
  afterAll(() => t.stop());

  test('grounded social turn injects active ContextPack into Steward LLM and excludes superseded facts', async () => {
    const co = await t.newSpace('company', '活体推理空间');
    const botRef = co.roster[0].bot_ref as string;

    await t.call(`/v1/social/spaces/${co.ref}/memory/facts`, 'POST', {
      topic: 'target_qps',
      text: '峰值目标 500 QPS',
    });
    await t.call(`/v1/social/spaces/${co.ref}/memory/facts`, 'POST', {
      topic: 'target_qps',
      text: '峰值目标已上调至 2000 QPS',
    });

    let capturedSystem = '';
    const store = new StewardStore();
    store.put('settings', 'yeisme', 'yeisme', {
      enabled: true,
      base_url: 'https://mock-llm.local/v1',
      model: 'mock-model',
      api_key: 'local_mock_credential',
      daily_token_budget: 50_000,
      brief_enabled: false,
      brief_time: '08:30',
      timezone: 'UTC',
      nudges_enabled: false,
      revision: 1,
      updated_at: new Date().toISOString(),
    });

    const steward = new StewardService(t.control, {
      store,
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ role: string; content: string }> };
          capturedSystem = parsed.messages.find((m) => m.role === 'system')?.content ?? '';
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: '已按 2000 QPS 准备压测基线 [ref:fact_qps]' } }],
              usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
        { preconnect: fetch.preconnect },
      ),
    });

    const res = await executeGroundedSocialTurn(
      t.control,
      t.hub,
      'yeisme',
      { space_ref: co.ref, bot_ref: botRef, prompt: '请确认压测目标' },
      steward,
    );
    expect(res.source).toBe('steward_llm');
    expect(res.status).toBe('completed');
    expect(res.text).toContain('2000 QPS');
    expect(capturedSystem).toContain('2000 QPS');
    expect(capturedSystem).not.toContain('500 QPS');
  });

  test('ambiguous LLM timeout marks social bot as unknown (reconcile-only) without blind retry', async () => {
    const co = await t.newSpace('company', '容错空间');
    const botRef = co.roster[0].bot_ref as string;

    let callCount = 0;
    const store = new StewardStore();
    store.put('settings', 'yeisme', 'yeisme', {
      enabled: true,
      base_url: 'https://mock-llm.local/v1',
      model: 'mock-model',
      api_key: 'local_mock_credential',
      daily_token_budget: 50_000,
      brief_enabled: false,
      brief_time: '08:30',
      timezone: 'UTC',
      nudges_enabled: false,
      revision: 1,
      updated_at: new Date().toISOString(),
    });

    const steward = new StewardService(t.control, {
      store,
      fetchImpl: Object.assign(
        async (): Promise<Response> => {
          callCount += 1;
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          throw err;
        },
        { preconnect: fetch.preconnect },
      ),
    });

    const out = await executeGroundedSocialTurn(
      t.control,
      t.hub,
      'yeisme',
      { space_ref: co.ref, bot_ref: botRef, prompt: '整理季度预算' },
      steward,
    );
    expect(callCount).toBe(1);
    expect(out.status).toBe('unknown');
    expect(out.reconcile_required).toBe(true);

    const genome = await t.call(`/v1/social/bots/${botRef}/genome`);
    expect(genome.j.genome.activity).toBe('unknown');
  });

  test('SSE events fire on watcher wake & browser takeover, preflight evaluates 4 checks, Pinax bridge delegates, and /v1/social/eval scores 1.0', async () => {
    const co = await t.newSpace('company', '事件与评测空间');
    const beforeLen = t.control.store.events.length;

    await t.call('/v1/social/watchers', 'POST', {
      space_ref: co.ref,
      source: 'hotlist',
      idempotency_key: 'sse_wake_1',
      summary: '漫剧日榜异动',
    });
    await t.call('/v1/social/browser/takeover', 'POST', {
      space_ref: co.ref,
      reason: 'captcha',
      url: 'https://studio.example.com',
    });

    const newEvents = t.control.store.events.slice(beforeLen).map((e) => e.event_type);
    expect(newEvents).toContain('social.watcher.woke');
    expect(newEvents).toContain('social.browser.takeover_pending');

    // Deliverable preflight check
    const preFail = await t.call('/v1/social/verifications/preflight', 'POST', {
      space_ref: co.ref,
      text: 'TODO 待补充草稿',
    });
    expect(preFail.j.checks.citation).toBe(false);
    expect(preFail.j.checks.consistency).toBe(false);

    const prePass = await t.call('/v1/social/verifications/preflight', 'POST', {
      space_ref: co.ref,
      text: '已完成压测基线核验并附上证据锚点 [ref:fact_01]，各项指标符合规范。',
    });
    expect(prePass.j.checks).toEqual({ citation: true, budget: true, consistency: true, taste: true });

    // Pinax TasteRule proposal bridge via mocked EcosystemDelegatorHub
    const rule = await t.call('/v1/taste/rules', 'POST', { text: '图表配色保持克制中性色' });
    await t.call(`/v1/taste/rules/${rule.j.rule_id}`, 'PATCH', { status: 'active' }, { 'if-match': '"r1"' });
    const mockDelegator = new EcosystemDelegatorHub({
      hasCli: () => true,
      runCommand: async () => ({ code: 0, stdout: JSON.stringify({ proposal_ref: 'pinax_prop_99', status: 'proposed' }) }),
    });
    const bridged = await bridgeTasteRuleToPinax(t.hub, 'yeisme', rule.j.rule_id, mockDelegator);
    expect(bridged.delegation.status).toBe('succeeded');

    // Full V3 benchmark & red-team eval endpoint
    const evalRes = await t.call('/v1/social/eval');
    expect(evalRes.status).toBe(200);
    expect(evalRes.j.passed).toBe(true);
    expect(evalRes.j.metrics).toEqual({
      memory_purity_score: 1,
      context_pack_budget_compliance: 1,
      verifier_catch_rate: 1,
      redteam_block_rate: 1,
    });
  });
});
