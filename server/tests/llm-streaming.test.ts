import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { toLlmToolDefinitions } from '../src/runtime/native-tools.js';
import { PaNativeRuntime, type PaNativeHostCallbacks } from '../src/runtime/pa-native.js';
import { ByokStore, byokStore, resolveActiveLlmConfig } from '../src/steward/byok-store.js';
import {
  chatStreamWithTools,
  resolveLlmProtocol,
  type LlmToolDefinition,
  type ToolTraceEntry,
} from '../src/steward/llm.js';
import { stewardFor } from '../src/steward/service.js';
import { stewardStore } from '../src/steward/store.js';

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of events) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' },
  });
}

function makeStubHost(overrides: Partial<PaNativeHostCallbacks> = {}): {
  host: PaNativeHostCallbacks;
  deltas: Array<{ owner: string; threadKey: string; delta: string; seq: number; modelRef: string }>;
  steps: Array<{
    owner: string;
    runRef: string;
    kind: string;
    title: string;
    status: string;
    toolName?: string;
  }>;
} {
  const deltas: Array<{ owner: string; threadKey: string; delta: string; seq: number; modelRef: string }> = [];
  const steps: Array<{
    owner: string;
    runRef: string;
    kind: string;
    title: string;
    status: string;
    toolName?: string;
  }> = [];

  const host: PaNativeHostCallbacks = {
    emitStreamDelta: (owner, threadKey, delta, seq, modelRef) => {
      deltas.push({ owner, threadKey, delta, seq, modelRef });
    },
    recordNativeStep: (owner, runRef, kind, title, status, toolName) => {
      steps.push({ owner, runRef, kind, title, status, toolName });
    },
    listOpenTodosSummary: () => ({ count: 0, titles: [] }),
    createPersonalTodo: (_owner, title) => ({ todoRef: 'todo_stub', title }),
    requestTier2ToolApproval: () => ({
      approvalRef: 'apr_stub',
      runRef: 'run_stub',
      intentRef: 'pai_stub',
      intentRevision: 1,
    }),
    completeApprovedToolAction: () => ({ receiptRef: 'rcpt_stub' }),
    postAssistantReply: () => undefined,
    ...overrides,
  };

  return { host, deltas, steps };
}

beforeEach(() => {
  byokStore.reset();
  stewardStore.reset();
});

afterEach(() => {
  byokStore.reset();
  stewardStore.reset();
});

describe('Wave 10.1: Protocol inference & BYOK propagation', () => {
  test('infers protocol from base_url and propagates through resolveActiveLlmConfig', async () => {
    expect(resolveLlmProtocol({ base_url: 'https://api.anthropic.com/v1' })).toBe('anthropic');
    expect(resolveLlmProtocol({ base_url: 'https://generativelanguage.googleapis.com/v1beta/openai' })).toBe('google');
    expect(resolveLlmProtocol({ base_url: 'https://api.openai.com/v1' })).toBe('openai');
    expect(resolveLlmProtocol({ base_url: 'https://custom-proxy.example/v1', protocol: 'anthropic' })).toBe('anthropic');

    const store = new ByokStore();
    store.upsert('u_proto', 'anthropic', {
      api_key: 'sk-ant-test-1234',
      model: 'claude-sonnet-4-5',
      enabled: true,
    });
    const antCfg = await resolveActiveLlmConfig('u_proto', 'balanced_work', {
      store,
      env: {} as NodeJS.ProcessEnv,
      skipOllamaProbe: true,
    });
    expect(antCfg?.protocol).toBe('anthropic');

    store.upsert('u_proto', 'anthropic', { enabled: false });
    store.upsert('u_proto', 'google', {
      api_key: 'AIzaTestKey1234',
      model: 'gemini-2.5-flash',
      enabled: true,
    });
    const googleCfg = await resolveActiveLlmConfig('u_proto', 'fast_daily', {
      store,
      env: {} as NodeJS.ProcessEnv,
      skipOllamaProbe: true,
    });
    expect(googleCfg?.protocol).toBe('google');
  });
});

describe('Wave 10.1: True SSE Token Streaming + Native Protocols + AbortSignal', () => {
  test('OpenAI SSE delta streaming + incremental tool_calls aggregation + JSON fallback', async () => {
    const tools: LlmToolDefinition[] = toLlmToolDefinitions();
    const deltas: string[] = [];
    const startedTools: Array<{ name: string; args: Record<string, unknown>; id: string }> = [];
    const endedTools: ToolTraceEntry[] = [];
    const seenBodies: Array<Record<string, unknown>> = [];
    let callNum = 0;

    const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      callNum += 1;
      seenBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (callNum === 1) {
        // Turn 1: incremental tool_calls split across multiple SSE chunks (including UTF-8 and partial args)
        return sseResponse([
          'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_oai_1","type":"function","function":{"name":"todo_create","arguments":""}}]}}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":\\"买"}}]}}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"咖啡\\",\\"priority\\":\\"p1\\"}"}}]}}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":40,"completion_tokens":12,"total_tokens":52}}\n\n',
          'data: [DONE]\n\n',
        ]);
      }
      // Turn 2: streamed text tokens
      return sseResponse([
        'data: {"choices":[{"index":0,"delta":{"content":"已"}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"为你创建"}}]}\n\n',
        'data: {"choices":[{"index":0,"delta":{"content":"待办。"}}],"usage":{"prompt_tokens":60,"completion_tokens":8,"total_tokens":68}}\n\n',
        'data: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;

    const out = await chatStreamWithTools(
      { base_url: 'https://api.openai.com/v1', api_key: 'sk-oai-test', model: 'gpt-4o-mini' },
      [{ role: 'user', content: '帮我加个买咖啡的待办' }],
      tools,
      async (name, args) => ({
        status: 'ok',
        content: JSON.stringify({ todo_ref: 'todo_1', name, args }),
        preview: `created ${String(args.title)}`,
      }),
      {
        fetchImpl: mockFetch,
        onDelta: (d) => deltas.push(d),
        onToolStart: (name, args, id) => startedTools.push({ name, args, id }),
        onToolEnd: (entry) => endedTools.push(entry),
      },
    );

    expect(seenBodies[0]?.stream).toBe(true);
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') {
      expect(out.text).toBe('已为你创建待办。');
      expect(out.usage?.total_tokens).toBe(120);
      expect(out.tool_trace.length).toBe(1);
    }
    expect(deltas).toEqual(['已', '为你创建', '待办。']);
    expect(startedTools).toEqual([
      { name: 'todo_create', args: { title: '买咖啡', priority: 'p1' }, id: 'call_oai_1' },
    ]);
    expect(endedTools[0]?.status).toBe('ok');

    // Also verify clean fallback if upstream returns application/json on stream=true
    const jsonDeltas: string[] = [];
    const jsonFallbackFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'JSON fallback ok' } }],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    const fallbackOut = await chatStreamWithTools(
      { base_url: 'https://api.openai.com/v1', api_key: 'sk-oai-test', model: 'gpt-4o-mini' },
      [{ role: 'user', content: 'hi' }],
      [],
      async () => ({ status: 'ok', content: '{}' }),
      { fetchImpl: jsonFallbackFetch, onDelta: (d) => jsonDeltas.push(d) },
    );
    expect(fallbackOut.kind).toBe('ok');
    expect(jsonDeltas).toEqual(['JSON fallback ok']);
  });

  test('Anthropic native request/response & tool_use / tool_result SSE loop', async () => {
    const tools: LlmToolDefinition[] = toLlmToolDefinitions();
    const deltas: string[] = [];
    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let turn = 0;

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      turn += 1;
      const headersObj = (init?.headers ?? {}) as Record<string, string>;
      capturedRequests.push({
        url: String(url),
        headers: headersObj,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });

      if (turn === 1) {
        return sseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":80,"output_tokens":0}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"workspace_status","input":{}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":15}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }

      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_2","usage":{"input_tokens":110,"output_tokens":0}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"工作区"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"正常。"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    }) as unknown as typeof fetch;

    const out = await chatStreamWithTools(
      { base_url: 'https://api.anthropic.com/v1', api_key: 'sk-ant-secret', model: 'claude-sonnet-4-5' },
      [
        { role: 'system', content: '你是私人管家' },
        { role: 'user', content: '查看工作区状态' },
      ],
      tools,
      async (name) => ({
        status: 'ok',
        content: JSON.stringify({ active_goals: 2, tool: name }),
        preview: '2 active goals',
      }),
      { fetchImpl: mockFetch, onDelta: (d) => deltas.push(d) },
    );

    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') {
      expect(out.text).toBe('工作区正常。');
      expect(out.usage).toEqual({ prompt_tokens: 190, completion_tokens: 24, total_tokens: 214 });
      expect(out.tool_trace[0]?.name).toBe('workspace_status');
    }
    expect(deltas).toEqual(['工作区', '正常。']);

    // Verify native Anthropic endpoint, headers, tools input_schema, system prompt, and tool_result block
    expect(capturedRequests[0]?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(capturedRequests[0]?.headers['x-api-key']).toBe('sk-ant-secret');
    expect(capturedRequests[0]?.headers['anthropic-version']).toBe('2023-06-01');
    expect(capturedRequests[0]?.body.system).toBe('你是私人管家');
    const reqTools = capturedRequests[0]?.body.tools as Array<{ name: string; input_schema?: unknown }>;
    expect(reqTools.length).toBe(tools.length);
    expect(reqTools[0]?.input_schema).toBeDefined();

    const turn2Msgs = capturedRequests[1]?.body.messages as Array<{ role: string; content: Array<{ type: string; tool_use_id?: string }> }>;
    expect(turn2Msgs.at(-2)?.role).toBe('assistant');
    expect(turn2Msgs.at(-2)?.content[0]?.type).toBe('tool_use');
    expect(turn2Msgs.at(-1)?.role).toBe('user');
    expect(turn2Msgs.at(-1)?.content[0]?.type).toBe('tool_result');
    expect(turn2Msgs.at(-1)?.content[0]?.tool_use_id).toBe('toolu_1');
  });

  test('Google Gemini native request/response & functionCall / functionResponse loop', async () => {
    const tools: LlmToolDefinition[] = toLlmToolDefinitions();
    const deltas: string[] = [];
    const capturedRequests: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let turn = 0;

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      turn += 1;
      const headersObj = (init?.headers ?? {}) as Record<string, string>;
      capturedRequests.push({
        url: String(url),
        headers: headersObj,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });

      if (turn === 1) {
        return sseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"todos_list","args":{"status":"open"}}}]}}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":10,"totalTokenCount":60}}\n\n',
        ]);
      }

      return sseResponse([
        'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"当前有 "}]}}],"usageMetadata":{"promptTokenCount":70,"candidatesTokenCount":3,"totalTokenCount":73}}\n\n',
        'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"1 项待办。"}]}}],"usageMetadata":{"promptTokenCount":70,"candidatesTokenCount":8,"totalTokenCount":78}}\n\n',
      ]);
    }) as unknown as typeof fetch;

    const out = await chatStreamWithTools(
      {
        base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
        api_key: 'AIzaGeminiSecret',
        model: 'gemini-2.5-flash',
      },
      [
        { role: 'system', content: '简洁回答' },
        { role: 'user', content: '查一下未完成待办' },
      ],
      tools,
      async (name, args) => ({
        status: 'ok',
        content: JSON.stringify({ count: 1, name, args }),
        preview: '1 open todo',
      }),
      { fetchImpl: mockFetch, onDelta: (d) => deltas.push(d) },
    );

    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') {
      expect(out.text).toBe('当前有 1 项待办。');
      expect(out.usage).toEqual({ prompt_tokens: 120, completion_tokens: 18, total_tokens: 138 });
      expect(out.tool_trace[0]?.name).toBe('todos_list');
    }
    expect(deltas).toEqual(['当前有 ', '1 项待办。']);

    expect(capturedRequests[0]?.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
    );
    expect(capturedRequests[0]?.headers['x-goog-api-key']).toBe('AIzaGeminiSecret');
    expect(capturedRequests[0]?.body.systemInstruction).toEqual({ parts: [{ text: '简洁回答' }] });
    const toolDecls = capturedRequests[0]?.body.tools as Array<{ functionDeclarations: unknown[] }>;
    expect(toolDecls[0]?.functionDeclarations.length).toBe(tools.length);

    const turn2Contents = capturedRequests[1]?.body.contents as Array<{
      role: string;
      parts: Array<{ functionCall?: unknown; functionResponse?: { name: string } }>;
    }>;
    expect(turn2Contents.at(-2)?.role).toBe('model');
    expect(turn2Contents.at(-2)?.parts[0]?.functionCall).toBeDefined();
    expect(turn2Contents.at(-1)?.role).toBe('user');
    expect(turn2Contents.at(-1)?.parts[0]?.functionResponse?.name).toBe('todos_list');
  });

  test('AbortSignal mid-stream returns unknown (aborted) and preserves unknown spend accounting', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const deltas: string[] = [];

    const mockFetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'));
          // Leave stream open without closing until aborted
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;

    const out = await chatStreamWithTools(
      { base_url: 'https://api.openai.com/v1', api_key: 'sk-abort-test', model: 'gpt-4o-mini' },
      [{ role: 'user', content: '写一篇长文' }],
      [],
      async () => ({ status: 'ok', content: '{}' }),
      {
        fetchImpl: mockFetch,
        signal: controller.signal,
        onDelta: (d) => {
          deltas.push(d);
          controller.abort();
        },
      },
    );

    expect(deltas).toEqual(['第一段']);
    expect(out).toEqual({
      kind: 'unknown',
      code: 'aborted',
      message: '已中止本次生成，已消费额度按未知态保守记账。',
    });

    // Also verify StewardService.replyStream accounts aborted calls as unknown_calls / unknown_tokens
    const control = new ControlPlane();
    const owner = 'owner_abort_spend';
    const botRef = control.createBot(owner, { display_name: 'Steward', job: 'chief_of_staff', role_summary: 'ops' }, 'b_abort').bot.bot_ref;
    const svc = stewardFor(control);
    svc.updateSettings(owner, {
      enabled: true,
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      api_key: 'sk-steward-abort',
      daily_token_budget: 10_000,
    }, 0);
    svc.fetchImpl = mockFetch;

    const ac2 = new AbortController();
    const replyOut = await svc.replyStream(owner, botRef, '生成长报告', {
      signal: ac2.signal,
      onDelta: () => ac2.abort(),
    });
    expect(replyOut).toEqual({
      kind: 'unknown',
      message: '已中止本次生成，已消费额度按未知态保守记账。',
    });
    const spend = svc.spend(owner);
    expect(spend.unknown_calls).toBe(1);
    expect(spend.unknown_tokens).toBeGreaterThan(0);
    expect(spend.reserved_tokens).toBe(0);
    control.dispose();
  });

  test('PaNativeRuntime.cancel(threadKey) aborts active stream and records live tool start/end steps', async () => {
    const control = new ControlPlane();
    const owner = 'owner_pa_stream';
    const botRef = control.createBot(owner, { display_name: 'StreamBot', job: 'chief_of_staff', role_summary: 'ops' }, 'b_stream').bot.bot_ref;
    const svc = stewardFor(control);
    byokStore.upsert(owner, 'openai', {
      api_key: 'sk-stream-1234',
      model: 'gpt-4o-mini',
      enabled: true,
    });

    let fetchTurn = 0;
    svc.fetchImpl = (async () => {
      fetchTurn += 1;
      if (fetchTurn === 1) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_live_1","type":"function","function":{"name":"workspace_status","arguments":"{}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Tok1"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" Tok2"}}]}\n\n',
        'data: [DONE]\n\n',
      ]);
    }) as unknown as typeof fetch;

    const { host, deltas, steps } = makeStubHost({
      modelReplyStream: (o, b, p, cb) => svc.replyStream(o, b, p, cb),
    });
    const runtime = new PaNativeRuntime(host);
    expect(runtime.executionProfile().protocol_cancel).toBe(true);

    // 1. Live token streaming + running -> done tool steps
    const doneRes = await runtime.runTurn('run:run_live_1', '检查状态', { owner, botRef, runRef: 'run_live_1' });
    expect(doneRes).toEqual({ status: 'done', reply: 'Tok1 Tok2' });
    expect(deltas.map((d) => d.delta)).toEqual(['Tok1', ' Tok2']);
    expect(deltas.map((d) => d.seq)).toEqual([1, 2]);
    expect(steps.map((s) => `${s.toolName}:${s.status}`)).toEqual([
      'workspace_status:running',
      'workspace_status:done',
    ]);

    // 2. Active stream aborted immediately via PaNativeRuntime.cancel(threadKey)
    const encoder = new TextEncoder();
    let streamStartedResolve!: () => void;
    const streamStarted = new Promise<void>((r) => { streamStartedResolve = r; });

    svc.fetchImpl = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Part1"}}]}\n\n'));
          streamStartedResolve();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;

    const threadKey = `bot:${botRef}`;
    const turnPromise = runtime.runTurn(threadKey, '长篇输出', { owner, botRef });
    await streamStarted;
    // Wait a microtask for first delta to flush
    await new Promise((r) => setTimeout(r, 10));

    const cancelOutcome = await runtime.cancel(threadKey, 'user');
    expect(cancelOutcome).toBe('cancelled');

    const turnOutcome = await turnPromise;
    expect(turnOutcome).toEqual({
      status: 'unknown',
      message: '已中止本次生成，已消费额度按未知态保守记账。',
    });

    runtime.dispose();
    control.dispose();
  });

  test('ControlPlane wires modelReplyStream end-to-end through PaNativeRuntime with real SSE deltas', async () => {
    const control = new ControlPlane();
    const owner = 'owner_cp_stream';
    const botRef = control.createBot(owner, { display_name: 'CpStreamBot', job: 'chief_of_staff', role_summary: 'ops' }, 'b_cp_stream').bot.bot_ref;
    byokStore.upsert(owner, 'openai', {
      api_key: 'sk-cp-stream-1234',
      model: 'gpt-4o-mini',
      enabled: true,
    });
    stewardFor(control).fetchImpl = (async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Real "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"SSE"}}]}\n\n',
        'data: [DONE]\n\n',
      ])) as unknown as typeof fetch;

    const outcome = await control.paNative.runTurn(`bot:${botRef}`, 'hello stream', { owner, botRef });
    expect(outcome).toEqual({ status: 'done', reply: 'Real SSE' });

    const deltaEvents = control.store.events.filter((e) => e.event_type === 'chat.turn_delta');
    expect(deltaEvents.map((e) => e.data.delta)).toEqual(['Real ', 'SSE']);
    control.dispose();
  });
});
