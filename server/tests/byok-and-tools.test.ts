import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { openDualModeAssistantDb } from '../src/db/client.js';
import { createHttpHandler } from '../src/http/server.js';
import { AcpRuntime } from '../src/runtime/acp.js';
import { buildBuiltinAdapterSpecs } from '../src/runtime/adapters.js';
import {
  NATIVE_AGENT_TOOLS,
  MAX_FS_READ_SAFE_BYTES,
  executeNativeTool,
  fsReadSafe,
  isSensitivePath,
  toLlmToolDefinitions,
} from '../src/runtime/native-tools.js';
import {
  BYOK_PRESET_IDS,
  ByokStore,
  byokStore,
  maskApiKey,
  resolveActiveLlmConfig,
} from '../src/steward/byok-store.js';
import { chatWithTools, type LlmToolDefinition } from '../src/steward/llm.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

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
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 9 Module A: BYOK Multi-Provider Store + HTTP routes + resolution chain', () => {
  test('CRUD, strict API key masking, live test endpoint, and PGlite persistence', async () => {
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const headers = { 'x-user-ref': 'owner_byok', 'content-type': 'application/json' };

    // Initial list returns all 7 presets with active_source=none
    const listRes = await handler(new Request('http://localhost/v1/byok/providers', { headers }));
    expect(listRes?.status).toBe(200);
    const listJson = (await listRes!.json()) as {
      items: Array<{ id: string; has_key: boolean; key_masked: string | null; enabled: boolean }>;
      total: number;
      active_source: string;
    };
    expect(listJson.total).toBe(BYOK_PRESET_IDS.length);
    expect(listJson.items.map((i) => i.id)).toEqual([...BYOK_PRESET_IDS]);
    expect(listJson.active_source).toBe('none');

    // Save OpenAI provider with raw secret key; response must NEVER contain raw secret
    const rawSecret = 'sk-proj-supersecret-98761234';
    const putRes = await handler(
      new Request('http://localhost/v1/byok/providers/openai', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          base_url: 'https://api.openai.com/v1',
          api_key: rawSecret,
          model: 'gpt-4o-mini',
          tier_models_json: {
            fast_daily: 'gpt-4o-mini',
            balanced_work: 'gpt-4o',
            deep_reasoning: 'o3-mini',
          },
          enabled: true,
        }),
      }),
    );
    expect(putRes?.status).toBe(200);
    const putText = await putRes!.text();
    expect(putText).not.toContain(rawSecret);
    const putView = JSON.parse(putText) as {
      id: string;
      has_key: boolean;
      key_masked: string;
      enabled: boolean;
      api_key?: string;
    };
    expect(putView.id).toBe('openai');
    expect(putView.has_key).toBe(true);
    expect(putView.key_masked).toBe('sk-…1234');
    expect(putView.api_key).toBeUndefined();
    expect(putView.enabled).toBe(true);

    // Subsequent GET also masks secret and reports active_source=byok
    const list2 = await handler(new Request('http://localhost/v1/byok/providers', { headers }));
    const list2Text = await list2!.text();
    expect(list2Text).not.toContain(rawSecret);
    const list2Json = JSON.parse(list2Text) as { active_source: string };
    expect(list2Json.active_source).toBe('byok');

    // Live ping via POST /v1/byok/providers/:id/test
    stewardFor(control).fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'OK' } }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    const testRes = await handler(
      new Request('http://localhost/v1/byok/providers/openai/test', { method: 'POST', headers }),
    );
    expect(testRes?.status).toBe(200);
    const testJson = (await testRes!.json()) as {
      ok: boolean;
      status: string;
      model: string;
      reply_preview: string;
      latency_ms: number;
    };
    expect(testJson.ok).toBe(true);
    expect(testJson.status).toBe('ok');
    expect(testJson.model).toBe('gpt-4o-mini');
    expect(testJson.reply_preview).toBe('OK');
    expect(testJson.latency_ms).toBeGreaterThanOrEqual(0);

    // Persistence across PGlite reopen
    const dbDir = makeTempDir('lares-byok-db-');
    const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dbDir });
    const store1 = new ByokStore();
    await store1.attach(o1.db);
    store1.upsert('owner_db', 'deepseek', {
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-deepseek-key-4321',
      model: 'deepseek-chat',
      tier_models_json: { deep_reasoning: 'deepseek-reasoner' },
      enabled: true,
    });
    await store1.settle();
    await o1.close();

    const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dbDir });
    const store2 = new ByokStore();
    await store2.attach(o2.db);
    const hydrated = store2.get('owner_db', 'deepseek');
    expect(hydrated.enabled).toBe(true);
    expect(hydrated.has_key).toBe(true);
    expect(hydrated.key_masked).toBe('sk-…4321');
    expect(hydrated.tier_models.deep_reasoning).toBe('deepseek-reasoner');
    await o2.close();
  });

  test('resolution chain: BYOK saved -> env vars -> local Ollama probe', async () => {
    const store = new ByokStore();

    // 1. Env fallback when no BYOK saved
    const envResolved = await resolveActiveLlmConfig('u1', 'deep_reasoning', {
      store,
      env: { DEEPSEEK_API_KEY: 'sk-env-deepseek-9999' } as NodeJS.ProcessEnv,
      skipOllamaProbe: true,
    });
    expect(envResolved).not.toBeNull();
    expect(envResolved?.source).toBe('env');
    expect(envResolved?.provider_id).toBe('deepseek');
    expect(envResolved?.model).toBe('deepseek-reasoner');

    // 2. Saved enabled BYOK overrides env
    store.upsert('u1', 'anthropic', {
      api_key: 'sk-ant-saved-7777',
      model: 'claude-sonnet-4-5',
      tier_models_json: { deep_reasoning: 'claude-opus-4-1' },
      enabled: true,
    });
    const byokResolved = await resolveActiveLlmConfig('u1', 'deep_reasoning', {
      store,
      env: { DEEPSEEK_API_KEY: 'sk-env-deepseek-9999' } as NodeJS.ProcessEnv,
      skipOllamaProbe: true,
    });
    expect(byokResolved?.source).toBe('byok');
    expect(byokResolved?.provider_id).toBe('anthropic');
    expect(byokResolved?.model).toBe('claude-opus-4-1');

    // 3. Ollama live probe fallback when neither BYOK nor env is set
    const emptyStore = new ByokStore();
    const okOllamaFetch = (async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const ollamaResolved = await resolveActiveLlmConfig('u1', 'fast_daily', {
      store: emptyStore,
      env: {} as NodeJS.ProcessEnv,
      ollamaFetch: okOllamaFetch,
      skipOllamaProbe: false,
    });
    expect(ollamaResolved?.source).toBe('ollama');
    expect(ollamaResolved?.provider_id).toBe('ollama');
    expect(ollamaResolved?.base_url).toBe('http://127.0.0.1:11434/v1');

    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-…abcd');
    expect(maskApiKey('')).toBeNull();
  });
});

describe('Wave 9 Module A/B: chatWithTools multi-turn loop', () => {
  test('executes multi-turn tool calls, accumulates usage, and returns final answer with trace', async () => {
    const tools: LlmToolDefinition[] = toLlmToolDefinitions();
    let callIdx = 0;
    const mockFetch = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'workspace_status', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (callIdx === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_2',
                      type: 'function',
                      function: { name: 'todo_create', arguments: JSON.stringify({ title: 'Ship Wave 9' }) },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 140, completion_tokens: 25, total_tokens: 165 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'All checked and todo created.' } }],
          usage: { prompt_tokens: 180, completion_tokens: 15, total_tokens: 195 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const out = await chatWithTools(
      { base_url: 'https://api.openai.com/v1', api_key: 'sk-test-1234', model: 'gpt-4o-mini' },
      [{ role: 'user', content: 'Check status and add a todo' }],
      tools,
      async (name, args) => ({
        status: 'ok',
        content: JSON.stringify({ ok: true, name, args }),
        preview: `${name} ok`,
      }),
      { fetchImpl: mockFetch, max_turns: 6 },
    );

    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') {
      expect(out.text).toBe('All checked and todo created.');
      expect(out.model).toBe('gpt-4o-mini');
      expect(out.tool_trace.length).toBe(2);
      expect(out.tool_trace[0]?.name).toBe('workspace_status');
      expect(out.tool_trace[1]?.name).toBe('todo_create');
      expect(out.usage?.total_tokens).toBe(480);
    }
  });
});

describe('Wave 9 Module B: 16 Native Agent Tools (Tier 0/1/2) + fs_read_safe denylist', () => {
  test('all Tier 0, Tier 1, and Tier 2 tools execute with proper guards', async () => {
    expect(NATIVE_AGENT_TOOLS.length).toBeGreaterThanOrEqual(16);
    const control = new ControlPlane();
    const owner = 'owner_tools';
    const botRef = control.createBot(owner, { display_name: 'Chief', job: 'chief_of_staff', role_summary: 'ops' }, 'b1').bot.bot_ref;
    const rootDir = makeTempDir('lares-fs-safe-');
    writeFileSync(join(rootDir, 'readme.txt'), 'Hello safe workspace', 'utf8');
    writeFileSync(join(rootDir, '.env'), 'SECRET=1', 'utf8');
    writeFileSync(join(rootDir, '.env.local'), 'SECRET=2', 'utf8');
    writeFileSync(join(rootDir, 'cert.pem'), 'PRIVATE', 'utf8');
    writeFileSync(join(rootDir, 'server.key'), 'PRIVATE', 'utf8');
    mkdirSync(join(rootDir, '.ssh'), { recursive: true });
    writeFileSync(join(rootDir, '.ssh', 'id_rsa'), 'PRIVATE', 'utf8');
    writeFileSync(join(rootDir, 'large.txt'), 'A'.repeat(MAX_FS_READ_SAFE_BYTES + 2048), 'utf8');

    const ctx = { control, owner, botRef, threadKey: `bot:${botRef}`, workspaceRoot: rootDir };

    // Tier 0 tools
    expect((await executeNativeTool(ctx, 'workspace_status', {})).status).toBe('ok');
    expect((await executeNativeTool(ctx, 'todos_list', {})).status).toBe('ok');
    expect((await executeNativeTool(ctx, 'assets_summary', {})).status).toBe('ok');
    expect((await executeNativeTool(ctx, 'fleet_list_threads', {})).status).toBe('ok');
    expect((await executeNativeTool(ctx, 'routines_list', {})).status).toBe('ok');

    // fs_read_safe: allows safe file, enforces 16KB cap, hard-blocks sensitive paths
    const safeRead = await executeNativeTool(ctx, 'fs_read_safe', { path: 'readme.txt' });
    expect(safeRead.status).toBe('ok');
    expect(JSON.parse(safeRead.content).content).toBe('Hello safe workspace');

    const largeRead = fsReadSafe('large.txt', rootDir);
    expect(largeRead.ok).toBe(true);
    if (largeRead.ok) {
      expect(largeRead.truncated).toBe(true);
      expect(Buffer.byteLength(largeRead.content, 'utf8')).toBe(MAX_FS_READ_SAFE_BYTES);
    }

    for (const blockedPath of ['.env', '.env.local', 'cert.pem', 'server.key', '.ssh/id_rsa', '../etc/passwd']) {
      const res = await executeNativeTool(ctx, 'fs_read_safe', { path: blockedPath });
      expect(res.status).toBe('blocked');
    }
    expect(isSensitivePath('.env.production').blocked).toBe(true);

    // Tier 1 tools
    const createdTodo = await executeNativeTool(ctx, 'todo_create', { title: 'Review PR', priority: 'p1' });
    expect(createdTodo.status).toBe('ok');
    const todoRef = JSON.parse(createdTodo.content).todo_ref as string;

    const doneTodo = await executeNativeTool(ctx, 'todo_complete', { todo_ref: todoRef });
    expect(doneTodo.status).toBe('ok');
    expect(JSON.parse(doneTodo.content).status).toBe('done');

    const art = await executeNativeTool(ctx, 'artifact_create', {
      title: 'Summary.md',
      content: '# Report\nAll green.',
    });
    expect(art.status).toBe('ok');

    const plan = await executeNativeTool(ctx, 'chief_of_staff_plan', { objective: 'Prepare weekly release' });
    expect(plan.status).toBe('ok');

    const sub = await executeNativeTool(ctx, 'subscription_add', {
      name: 'Domain Renewal',
      category: 'domain',
      provider: 'Cloudflare',
      expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
    });
    expect(sub.status).toBe('ok');

    // Tier 2 tools: all must return approval_required (never bypass approval)
    const fleetGate = await executeNativeTool(ctx, 'fleet_dispatch_thread', {
      title: 'Deploy worker',
      prompt: 'Run migration',
    });
    expect(fleetGate.status).toBe('approval_required');

    const cleanupGate = await executeNativeTool(ctx, 'steward_cleanup_proposal', {
      title: 'Prune stale cache',
      action_kind: 'delete_cache',
      affected_assets: ['asset_cache_1'],
      irreversible_note: 'Removes local cache files',
      estimated_reclaim_bytes: 1024 * 1024,
    });
    expect(cleanupGate.status).toBe('approval_required');
    expect(JSON.parse(cleanupGate.content).status).toBe('pending_approval');

    expect(
      (await executeNativeTool(ctx, 'office_send_message', { recipient: 'alice', body: 'Hello' })).status,
    ).toBe('approval_required');
    expect(
      (await executeNativeTool(ctx, 'calendar_invite', { title: 'Sync', attendees: ['alice@example.com'] })).status,
    ).toBe('approval_required');
    expect(
      (await executeNativeTool(ctx, 'document_writeback', { document_ref: 'doc_1', summary: 'Update Q4 section' })).status,
    ).toBe('approval_required');
  });

  test('PaNativeRuntime.runTurn uses BYOK chatWithTools when configured, and hints /system#byok when unconfigured', async () => {
    const control = new ControlPlane();
    const owner = 'owner_native';
    const botRef = control.createBot(owner, { display_name: 'Lares', job: 'chief_of_staff', role_summary: 'helper' }, 'b_native').bot.bot_ref;

    // 1. No LLM configured -> clean response with /system#byok hint (no echo stub)
    const noLlm = await control.paNative.runTurn(`bot:${botRef}`, 'hi', { owner, botRef });
    expect(noLlm.status).toBe('done');
    if (noLlm.status === 'done') {
      expect(noLlm.reply).toContain('/system#byok');
      expect(noLlm.reply).not.toContain('已收到「hi」');
    }

    // 2. Configure BYOK provider -> runTurn executes chatWithTools and records steps
    byokStore.upsert(owner, 'openai', {
      api_key: 'sk-native-test-5678',
      model: 'gpt-4o-mini',
      enabled: true,
    });
    let turnCall = 0;
    stewardFor(control).fetchImpl = (async () => {
      turnCall += 1;
      if (turnCall === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'workspace_status', arguments: '{}' } }],
                },
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Hi! Your workspace is healthy with 0 pending approvals.' } }],
          usage: { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const withLlm = await control.paNative.runTurn(`bot:${botRef}`, 'hi', { owner, botRef });
    expect(withLlm).toEqual({
      status: 'done',
      reply: 'Hi! Your workspace is healthy with 0 pending approvals.',
    });
    expect(turnCall).toBe(2);
  });
});

describe('Wave 9 Module B: ACP Handshake Probe (fail-closed + guaranteed teardown)', () => {
  test('fail-closed when binary missing, disabled, or non-ACP; succeeds with mock ACP server', async () => {
    const specs = buildBuiltinAdapterSpecs({});
    const spec = specs.find((s) => s.runtime_ref === 'rt_claude_code')!;

    // 1. Missing binary -> fail-closed not_installed
    const missing = new AcpRuntime(spec, { bin: '/nonexistent/acp-missing-bin', enabled: true });
    const missingRes = await missing.handshake(1000);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.state).toBe('not_installed');
    missing.dispose();

    // 2. Mock ACP initialize server -> ok: true with agent_info & capabilities
    const dir = makeTempDir('lares-acp-mock-');
    const mockScript = join(dir, 'mock-acp.mjs');
    writeFileSync(
      mockScript,
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'mock-acp-agent', version: '1.2.3' },
        agentCapabilities: { loadSession: false, promptCapabilities: { image: false } }
      }
    }) + '\\n');
  }
});
`,
      'utf8',
    );
    chmodSync(mockScript, 0o755);

    const mockRt = new AcpRuntime(spec, { bin: mockScript, args: [], enabled: true });
    const okRes = await mockRt.handshake(3000);
    expect(okRes.ok).toBe(true);
    expect(okRes.state).toBe('ready');
    expect(okRes.agent_info).toEqual({ name: 'mock-acp-agent', version: '1.2.3' });
    expect(okRes.capabilities).toEqual({ loadSession: false, promptCapabilities: { image: false } });
    mockRt.dispose();

    // 3. HTTP endpoint POST /v1/runtimes/:ref/handshake fail-closed for non-ACP & unknown
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const headers = { 'x-user-ref': 'owner_acp', 'content-type': 'application/json' };

    const nativeRes = await handler(
      new Request('http://localhost/v1/runtimes/rt_pa_native/handshake', { method: 'POST', headers, body: '{}' }),
    );
    expect(nativeRes?.status).toBe(200);
    const nativeJson = (await nativeRes!.json()) as { ok: boolean; runtime_ref: string; error?: string };
    expect(nativeJson.ok).toBe(false);
    expect(nativeJson.runtime_ref).toBe('rt_pa_native');

    const notFoundRes = await handler(
      new Request('http://localhost/v1/runtimes/rt_unknown_xyz/handshake', { method: 'POST', headers, body: '{}' }),
    );
    expect(notFoundRes?.status).toBe(404);
  });
});
