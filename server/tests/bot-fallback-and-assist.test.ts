import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createSeededControlPlane, createServer } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';
import { byokStore } from '../src/steward/byok-store.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  byokStore.reset();
  stewardStore.reset();
  setEnv('LARES_SKIP_OLLAMA_PROBE', '1');
  setEnv('HERMES_MODE', undefined);
  setEnv('PA_RUNTIME_CODEX', '0');
  for (const k of [
    'OPENAI_API_KEY',
    'DEEPSEEK_API_KEY',
    'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'LARES_LLM_API_KEY',
    'LARES_LLM_BASE_URL',
    'LARES_LLM_MODEL',
  ]) {
    setEnv(k, undefined);
  }
});

afterEach(() => {
  byokStore.reset();
  stewardStore.reset();
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
});

describe('PATCH /v1/bots/:ref model_tier, model_override & fallback_chain', () => {
  test('validates, persists, projects, emits events, and clears model_override with null', async () => {
    const control = createSeededControlPlane(undefined, 'alice');
    const handler = createHttpHandler(control);
    const headers = { 'x-user-ref': 'alice', 'content-type': 'application/json' };

    const createdRes = await handler(
      new Request('http://localhost/v1/bots', {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'bot-fb-create-1' },
        body: JSON.stringify({ display_name: '架构助手', job: 'research', role_summary: '深度分析' }),
      }),
    );
    expect(createdRes?.status).toBe(201);
    const created = (await createdRes!.json()) as { bot: { bot_ref: string; revision: number } };
    const botRef = created.bot.bot_ref;

    const patchRes = await handler(
      new Request(`http://localhost/v1/bots/${botRef}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': String(created.bot.revision) },
        body: JSON.stringify({
          model_tier: 'deep_reasoning',
          model_override: { provider_id: 'openai', model: 'gpt-5.4' },
          fallback_chain: [
            { kind: 'model', provider_id: 'deepseek', model: 'deepseek-chat', on_error: ['rate_limit', 'timeout'] },
            { kind: 'runtime', runtime_ref: 'rt_pa_native', on_error: ['unavailable'] },
          ],
          fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true },
        }),
      }),
    );
    expect(patchRes?.status).toBe(200);
    const patched = (await patchRes!.json()) as {
      bot: {
        revision: number;
        model_tier?: string;
        model_override?: { provider_id?: string; model: string };
        fallback_chain?: Array<{ kind: string; provider_id?: string; runtime_ref?: string }>;
        fallback_policy?: { max_hops?: number; fail_closed_on_exhausted?: boolean; notify_in_chat?: boolean };
      };
    };
    expect(patched.bot.revision).toBe(2);
    expect(patched.bot.model_tier).toBe('deep_reasoning');
    expect(patched.bot.model_override).toEqual({ provider_id: 'openai', model: 'gpt-5.4' });
    expect(patched.bot.fallback_chain).toHaveLength(2);
    expect(patched.bot.fallback_policy).toEqual({ max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true });

    // Audit & chat events emitted
    expect(control.store.events.some((e) => e.event_type === 'bot.updated' && e.aggregate_ref === botRef)).toBe(true);
    const msgs = control.listBotMessages('alice', botRef).messages;
    expect(msgs.some((m) => m.kind === 'event' && m.event?.type === 'job_changed' && m.body.includes('执行配置'))).toBe(true);

    // Clear model_override with null
    const clearRes = await handler(
      new Request(`http://localhost/v1/bots/${botRef}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': '2' },
        body: JSON.stringify({ model_override: null }),
      }),
    );
    expect(clearRes?.status).toBe(200);
    const cleared = (await clearRes!.json()) as { bot: { model_override?: unknown; revision: number } };
    expect(cleared.bot.revision).toBe(3);
    expect(cleared.bot.model_override).toBeUndefined();

    // Validation failures
    const badTier = await handler(
      new Request(`http://localhost/v1/bots/${botRef}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': '3' },
        body: JSON.stringify({ model_tier: 'ultra_mega' }),
      }),
    );
    expect(badTier?.status).toBe(400);

    const badRuntimeStep = await handler(
      new Request(`http://localhost/v1/bots/${botRef}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': '3' },
        body: JSON.stringify({ fallback_chain: [{ kind: 'runtime', runtime_ref: 'rt_missing' }] }),
      }),
    );
    expect(badRuntimeStep?.status).toBe(400);
  });
});

describe('Bot fallback chain execution & fail-closed exhaustion', () => {
  test('429 rate_limit on primary falls back through matching step, records trace, and notifies in chat', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const { bot } = control.createBot(owner, { display_name: '值班 Bot', job: 'research' }, 'fb-bot-1');

    byokStore.upsert(owner, 'openai', {
      base_url: 'https://primary.example/v1',
      api_key: 'sk-primary-1234',
      model: 'gpt-4o',
      enabled: true,
    });
    byokStore.upsert(owner, 'deepseek', {
      base_url: 'https://fallback.example/v1',
      api_key: 'sk-fallback-5678',
      model: 'deepseek-chat',
      enabled: false,
    });
    byokStore.upsert(owner, 'anthropic', {
      base_url: 'https://third.example/v1',
      api_key: 'sk-third-9012',
      model: 'claude-3-5-haiku-latest',
      enabled: false,
    });

    control.updateBot(
      owner,
      bot.bot_ref,
      {
        runtime_ref: 'rt_pa_native',
        model_override: { provider_id: 'openai', model: 'gpt-4o' },
        fallback_chain: [
          // Should be skipped on rate_limit because on_error is timeout only
          { kind: 'model', provider_id: 'anthropic', model: 'claude-3-5-haiku-latest', on_error: ['timeout'] },
          { kind: 'model', provider_id: 'deepseek', model: 'deepseek-chat', on_error: ['rate_limit', 'unavailable'] },
        ],
        fallback_policy: { max_hops: 3, fail_closed_on_exhausted: true, notify_in_chat: true },
      },
      '1',
    );

    const seenUrls: string[] = [];
    stewardFor(control).fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.startsWith('https://primary.example')) {
        return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 });
      }
      if (url.startsWith('https://fallback.example')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '由 DeepSeek 备用通道完成回答。' } }],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    control.sendBotMessage(owner, bot.bot_ref, { body: '请分析本周数据' }, 'msg-fb-1');
    await control.flushReplies();

    // Anthropic was skipped (timeout only), DeepSeek answered
    expect(seenUrls.some((u) => u.startsWith('https://primary.example'))).toBe(true);
    expect(seenUrls.some((u) => u.startsWith('https://third.example'))).toBe(false);
    expect(seenUrls.some((u) => u.startsWith('https://fallback.example'))).toBe(true);

    const trace = control.getLastTurnFallbackTrace(`bot:${bot.bot_ref}`);
    expect(trace).toBeDefined();
    expect(trace).toHaveLength(1);
    expect(trace![0]).toMatchObject({
      from: 'openai/gpt-4o',
      to: 'deepseek/deepseek-chat',
      reason: 'rate_limit:rate_limited',
      ok: true,
    });
    expect(control.paNative.getThreadState(`bot:${bot.bot_ref}`).lastFallbackTrace).toEqual(trace);
    expect(control.store.events.some((e) => e.event_type === 'bot.fallback_resolved')).toBe(true);

    const msgs = control.listBotMessages(owner, bot.bot_ref).messages;
    expect(msgs.some((m) => m.author.kind === 'bot' && m.body.includes('DeepSeek 备用通道'))).toBe(true);
    expect(msgs.some((m) => m.author.kind === 'system' && m.body.includes('已降级至 deepseek/deepseek-chat'))).toBe(true);
  });

  test('fails closed and respects max_hops when all fallback steps fail', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const { bot } = control.createBot(owner, { display_name: '容灾 Bot', job: 'research' }, 'fb-bot-2');

    byokStore.upsert(owner, 'openai', {
      base_url: 'https://primary.example/v1',
      api_key: 'sk-primary-1234',
      model: 'gpt-4o',
      enabled: true,
    });
    byokStore.upsert(owner, 'deepseek', {
      base_url: 'https://fb1.example/v1',
      api_key: 'sk-fb1-1234',
      model: 'deepseek-chat',
      enabled: false,
    });
    byokStore.upsert(owner, 'openrouter', {
      base_url: 'https://fb2.example/v1',
      api_key: 'sk-fb2-1234',
      model: 'openrouter/auto',
      enabled: false,
    });

    control.updateBot(
      owner,
      bot.bot_ref,
      {
        model_override: { provider_id: 'openai', model: 'gpt-4o' },
        fallback_chain: [
          { kind: 'model', provider_id: 'deepseek', model: 'deepseek-chat', on_error: ['any'] },
          { kind: 'model', provider_id: 'openrouter', model: 'openrouter/auto', on_error: ['any'] },
        ],
        fallback_policy: { max_hops: 1, fail_closed_on_exhausted: true, notify_in_chat: true },
      },
      '1',
    );

    const calls: string[] = [];
    stewardFor(control).fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.startsWith('https://primary.example')) {
        return new Response('rate limit', { status: 429 });
      }
      return new Response('bad auth', { status: 401 });
    }) as unknown as typeof fetch;

    const turnOut = await control.paNative.sendTurn(`bot:${bot.bot_ref}`, '你好', { owner, botRef: bot.bot_ref });
    expect(turnOut.status).toBe('rejected');
    if (turnOut.status !== 'done') {
      expect(turnOut.message).toContain('fail-closed');
    }
    // max_hops: 1 prevented openrouter from being called
    expect(calls).toHaveLength(2);
    const trace = control.paNative.getLastFallbackTrace(`bot:${bot.bot_ref}`);
    expect(trace).toHaveLength(1);
    expect(trace![0]).toMatchObject({
      from: 'openai/gpt-4o',
      to: 'deepseek/deepseek-chat',
      reason: 'rate_limit:rate_limited',
      ok: false,
    });
  });

  test('runtime fallback recovers when primary runtime is unavailable', async () => {
    const control = new ControlPlane();
    const owner = 'alice';
    const { bot } = control.createBot(owner, { display_name: '双核 Bot', job: 'custom' }, 'fb-rt-1');
    // rt_codex is disabled by default unless PA_RUNTIME_CODEX=1
    control.updateBot(
      owner,
      bot.bot_ref,
      {
        runtime_ref: 'rt_codex',
        fallback_chain: [{ kind: 'runtime', runtime_ref: 'rt_pa_native', on_error: ['unavailable'] }],
        fallback_policy: { max_hops: 2, fail_closed_on_exhausted: true, notify_in_chat: true },
      },
      '1',
    );

    control.sendBotMessage(owner, bot.bot_ref, { body: '查看工具' }, 'msg-rt-fb-1');
    await control.flushReplies();

    const trace = control.getLastTurnFallbackTrace(`bot:${bot.bot_ref}`);
    expect(trace).toHaveLength(1);
    expect(trace![0]).toMatchObject({ from: 'rt_codex', to: 'rt_pa_native', ok: true });
    const msgs = control.listBotMessages(owner, bot.bot_ref).messages;
    expect(msgs.some((m) => m.author.kind === 'bot' && m.body.includes('原生内核'))).toBe(true);
  });
});

describe('POST /v1/steward/form-assist', () => {
  test('runs deterministic CN/EN structured parser (0 tokens), live router LLM, and lock-screen 423 guard', async () => {
    const control = new ControlPlane();
    const server = createServer(control, 0, '127.0.0.1');
    const base = `http://127.0.0.1:${server.port}`;
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/v1/steward/form-assist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user-ref': 'alice', ...headers },
        body: JSON.stringify(body),
      });

    try {
      // 1. Validation checks
      expect((await post({ kind: 'unknown', prompt: 'hi' })).status).toBe(400);
      expect((await post({ kind: 'bot', prompt: '   ' })).status).toBe(400);

      // 2. Local deterministic mode for all 5 kinds
      const botRes = await post({
        kind: 'bot',
        prompt: '创建一个叫「审计官」的研究助手，使用深度推理模型和 Codex 运行时，负责代码审校',
      });
      expect(botRes.status).toBe(200);
      const botJson = (await botRes.json()) as { source: string; patch: Record<string, unknown>; summary: string[] };
      expect(botJson.source).toBe('local_deterministic');
      expect(botJson.patch).toMatchObject({
        display_name: '审计官',
        job: 'research',
        model_tier: 'deep_reasoning',
        runtime_ref: 'rt_codex',
      });
      expect(botJson.summary.length).toBeGreaterThan(0);

      const fbRes = await post({
        kind: 'fallback',
        prompt: '遇到 429 限流或超时时降级到 deepseek，最多 2 跳',
      });
      expect(fbRes.status).toBe(200);
      const fbJson = (await fbRes.json()) as { source: string; patch: { fallback_chain: unknown[]; fallback_policy: { max_hops: number } } };
      expect(fbJson.source).toBe('local_deterministic');
      expect(fbJson.patch.fallback_chain.length).toBeGreaterThan(0);
      expect(fbJson.patch.fallback_policy.max_hops).toBe(2);

      const budgetRes = await post({ kind: 'budget', prompt: '每天预算 12万 token，最多 30 次运行，超额暂停' });
      expect(budgetRes.status).toBe(200);
      const budgetJson = (await budgetRes.json()) as { patch: Record<string, unknown> };
      expect(budgetJson.patch).toMatchObject({ daily_token_budget: 120000, runs_per_day: 30, over_budget_policy: 'pause' });

      const subRes = await post({ kind: 'subscription', prompt: '订阅 Claude Pro 每月 20 美元' });
      expect(subRes.status).toBe(200);
      const subJson = (await subRes.json()) as { patch: Record<string, unknown> };
      expect(subJson.patch).toMatchObject({ monthly_cost: 20, currency: 'USD', billing_cycle: 'monthly' });

      const teamRes = await post({ kind: 'team', prompt: '创建一个叫「发布小队」的并行编队，3 并发，预算 80' });
      expect(teamRes.status).toBe(200);
      const teamJson = (await teamRes.json()) as { patch: Record<string, unknown> };
      expect(teamJson.patch).toMatchObject({
        display_name: '发布小队',
        collaboration_mode: 'parallel',
        policy: { max_concurrent_runs: 3, budget_units: 80 },
      });

      // 3. Live router LLM configured -> returns llm_router JSON
      byokStore.upsert('alice', 'openai', {
        base_url: 'https://router.example/v1',
        api_key: 'sk-router-1234',
        model: 'gpt-4o-mini',
        router_chat: 'gpt-4o-mini',
        enabled: true,
      });
      stewardFor(control).fetchImpl = (async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reply: '已按路由器模型生成编排建议。',
                    patch: { model_tier: 'balanced_work', display_name: '智能助手' },
                    summary: ['模型档位设为 balanced_work'],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch;

      const llmRes = await post({ kind: 'bot', prompt: '帮我配一个均衡日常助手' });
      expect(llmRes.status).toBe(200);
      const llmJson = (await llmRes.json()) as { source: string; model: string; patch: Record<string, unknown> };
      expect(llmJson.source).toBe('llm_router');
      expect(llmJson.model).toBe('gpt-4o-mini');
      expect(llmJson.patch).toMatchObject({ model_tier: 'balanced_work', display_name: '智能助手' });

      // 4. Lock-screen 423 fail-closed
      control.store.deviceLocked.set('alice', true);
      const lockedRes = await post({ kind: 'bot', prompt: 'test' });
      expect(lockedRes.status).toBe(423);
      expect(((await lockedRes.json()) as { error: { code: string } }).error.code).toBe('device_locked');
    } finally {
      server.stop(true);
      control.dispose();
    }
  });
});

describe('client-core paneLayout & mock.ts cohesive Q4 demo data', () => {
  test('paneLayout validates dock/tabs/splitRatio safely and preserves backward-compat key list when omitted', async () => {
    const clientCoreModPath = '../../packages/client-core/src/index.ts';
    const { cleanPrefs, loadSafePreferences, SAFE_PREFS_STORAGE_KEY } = (await import(clientCoreModPath)) as {
      cleanPrefs: (raw: Record<string, unknown>) => Record<string, unknown>;
      loadSafePreferences: (storage?: Pick<Storage, 'getItem' | 'removeItem' | 'key' | 'length'>) => {
        paneLayout?: {
          dock?: string;
          splitSecondary?: boolean;
          secondaryTab?: string;
          splitTab?: string;
          tabOrder?: string[];
          splitRatio?: number;
        };
      };
      SAFE_PREFS_STORAGE_KEY: string;
    };
    const withLayout = loadSafePreferences({
      getItem: (k: string) =>
        k === SAFE_PREFS_STORAGE_KEY
          ? JSON.stringify({
              paneLayout: {
                dock: 'bottom',
                splitSecondary: true,
                secondaryTab: 'memory',
                splitTab: 'ade',
                tabOrder: ['memory', 'ade', 'bad tab!'],
                splitRatio: 0.95,
              },
            })
          : null,
      removeItem: () => undefined,
      key: () => null,
      length: 0,
    });
    expect(withLayout.paneLayout).toEqual({
      dock: 'bottom',
      splitSecondary: true,
      secondaryTab: 'memory',
      splitTab: 'ade',
      tabOrder: ['memory', 'ade'],
      splitRatio: 0.8,
    });
    // Default prefs provides paneLayout
    expect(loadSafePreferences(undefined).paneLayout?.dock).toBe('right');
    // Omitted paneLayout does not inject extra keys into cleanPrefs output
    expect(cleanPrefs({})).not.toHaveProperty('paneLayout');
  });

  test('MockPersonalAssistantTransport provides cohesive Q4 launch DAG todos and bot fallback chains', async () => {
    const mockModule = '@pa/api-mocks';
    const { MockPersonalAssistantTransport } = (await import(mockModule)) as {
      MockPersonalAssistantTransport: new (scenario?: string) => {
        probeAndLoad(): Promise<{
          snapshot: {
            goals: Array<{ ref: string; title: string }>;
            todos: Array<{
              goal_ref?: string;
              draft_status?: string;
              worktree_branch?: string;
              acceptance_criteria?: string;
              usage_rollup?: unknown;
              comments?: unknown[];
            }>;
            bots: Array<{
              bot_ref: string;
              revision?: number;
              model_tier?: string;
              fallback_chain?: unknown[];
            }>;
          };
        }>;
        updateBot(input: Record<string, unknown>): Promise<{
          bot: { model_tier?: string; model_override?: { provider_id?: string; model: string } };
        }>;
      };
    };
    const mock = new MockPersonalAssistantTransport('normal');
    const { snapshot } = await mock.probeAndLoad();
    expect(snapshot.goals.some((g) => g.ref === 'goal_q4_launch_04' && g.title === 'Q4 产品发布与宣发')).toBe(true);

    const q4Todos = snapshot.todos.filter((t) => t.goal_ref === 'goal_q4_launch_04');
    expect(q4Todos).toHaveLength(6);
    expect(q4Todos.filter((t) => t.draft_status === 'pending_confirm')).toHaveLength(2);
    expect(q4Todos.every((t) => Boolean(t.worktree_branch) && Boolean(t.acceptance_criteria) && Boolean(t.usage_rollup))).toBe(true);
    expect(q4Todos.some((t) => (t.comments?.length ?? 0) > 0)).toBe(true);

    // Check bot model_tier & fallback_chain + updateBot support
    const steward = snapshot.bots.find((b) => b.bot_ref === 'bot_hermes_steward')!;
    expect(steward.model_tier).toBe('balanced_work');
    expect(steward.fallback_chain?.length).toBeGreaterThanOrEqual(1);

    const updated = await mock.updateBot({
      botRef: steward.bot_ref,
      expectedRevision: steward.revision ?? 1,
      modelTier: 'deep_reasoning',
      modelOverride: { provider_id: 'openai', model: 'gpt-5.4' },
      idempotencyKey: 'mock-upd-1',
    });
    expect(updated.bot.model_tier).toBe('deep_reasoning');
    expect(updated.bot.model_override).toEqual({ provider_id: 'openai', model: 'gpt-5.4' });
  });
});
