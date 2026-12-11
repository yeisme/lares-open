import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../core.js';
import { createHttpHandler } from '../http/server.js';
import { executeCliArgs } from '../cli.js';
import { PersonalAssistantMcpServer } from '../mcp.js';
import { executeNativeTool } from '../runtime/native-tools.js';
import { decisionStatus, evaluateForOwner } from './routes.js';
import {
  type DecisionClientOptions,
  evaluateDecisions,
  resolveGoogleDecisionConfig,
  uploadFileForDecision,
} from './client.js';
import type { DecisionEvaluateRequest } from '../../../packages/contracts/src/gemini-decisions.js';

const owner = 'decision-test';
const testKey = 'test-only-google-key-1234';
const env = { GEMINI_API_KEY: testKey, GEMINI_BASE_URL: 'https://provider.invalid/v1beta/openai/' };
const cfg = resolveGoogleDecisionConfig(owner, { env });
const request: DecisionEvaluateRequest = {
  input: 'Read this.',
  questions: {
    yes: { type: 'noul', instructions: 'Is this clear?' },
    topic: { type: 'choice', instructions: 'Pick a topic.', criteria: { a: 'Music', b: 'Art' } },
    rank: { type: 'score', instructions: 'Score the draft.', criteria: { 1: 'Poor', 2: 'Good' } },
  },
};
function answer(init: RequestInit) {
  const body = JSON.parse(String(init.body));
  const results = Object.fromEntries(
    Object.entries(body.questions).map(([key, value]) => {
      const q = value as { type: string };
      return [
        key,
        q.type === 'choice'
          ? { choice: 'b', confidence: 0.9, probabilities: { a: 0.1, b: 0.9 } }
          : q.type === 'score'
          ? { score: 2, confidence: 1, probabilities: { 1: 0, 2: 1 } }
          : { noul: 0.98, confidence: 0.98 },
      ];
    }),
  );
  return Response.json({
    results,
    usageMetadata: { promptTokenCount: 125, candidatesTokenCount: 0, totalTokenCount: 125 },
  });
}
let control: ControlPlane;
let priorEnv: Record<string, string | undefined>;
beforeEach(() => {
  priorEnv = Object.fromEntries(Object.keys(env).concat('LARES_ENABLE_MEDIA').map((k) => [k, process.env[k]]));
  Object.assign(process.env, env, { LARES_ENABLE_MEDIA: 'false' });
  control = new ControlPlane();
});
afterEach(() => {
  control.dispose();
  for (const [k, v] of Object.entries(priorEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test('owner BYOK overrides environment, normalizes base URL and only exposes a masked hint', () => {
  expect(cfg).toMatchObject({ ready: true, source: 'env_gemini', base_url: 'https://provider.invalid/v1beta' });
  const actual = resolveGoogleDecisionConfig(owner, {
    env,
    store: {
      getRaw: () => ({
        owner_ref: owner,
        provider_id: 'google',
        enabled: true,
        api_key: 'other-owner-key',
        base_url: 'https://tenant.invalid/openai',
        model: '',
        tier_models_json: {},
        updated_at: '',
      }),
    },
  });
  expect(actual).toMatchObject({
    source: 'byok_google',
    base_url: 'https://tenant.invalid/v1beta',
    api_key: 'other-owner-key',
  });
  expect(decisionStatus(control, owner)).toMatchObject({
    ready: true,
    source: 'env_gemini',
    vertical_media_enabled: false,
    output_tokens_billed: 0,
  });
  expect(JSON.stringify(decisionStatus(control, owner))).not.toContain(testKey);
});

test('all question types, native multimodal input, authentication and 1001-question aggregation', async () => {
  const seen: number[] = [];
  const fetchImpl: NonNullable<DecisionClientOptions['fetchImpl']> = async (url, init) => {
    expect(url).toBe('https://provider.invalid/v1beta/decisions');
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe(testKey);
    const body = JSON.parse(String(init.body));
    seen.push(Object.keys(body.questions).length);
    expect(body.model).toBe('gemini-decision-1');
    expect(body.input[0].fileData.fileUri).toBe('https://provider.invalid/files/a');
    return answer(init);
  };
  const questions = {
    ...request.questions,
    ...Object.fromEntries(Array.from({ length: 998 }, (_, i) => ['q' + i, request.questions.yes])),
  };
  const result = await evaluateDecisions(cfg, {
    ...request,
    questions,
    input: [{ type: 'file_uri', mime_type: 'video/mp4', file_uri: 'https://provider.invalid/files/a' }],
  }, { fetchImpl });
  expect(seen).toEqual([1000, 1]);
  expect(result.kind).toBe('ok');
  if (result.kind !== 'ok') throw Error('missing response');
  expect(result.response.results.topic).toMatchObject({ choice: 'b' });
  expect(result.response.results.rank).toMatchObject({ score: 2 });
  expect(Object.keys(result.response.results)).toHaveLength(1001);
  expect(result.response.usage).toEqual({
    prompt_token_count: 250,
    candidates_token_count: 0,
    total_token_count: 250,
    estimated_cost_usd: 0.000025,
  });
});

test('definite rejection vs uncertain send, partial batches and malformed success never fabricate usage or expose upstream secrets', async () => {
  for (
    const [status, kind] of [[400, 'failed'], [401, 'failed'], [403, 'failed'], [429, 'failed'], [500, 'unknown'], [
      504,
      'unknown',
    ], [200, 'unknown']] as const
  ) {
    const r = await evaluateDecisions(cfg, request, { fetchImpl: async () => new Response(testKey, { status }) });
    expect(r.kind).toBe(kind);
    expect(JSON.stringify(r)).not.toContain(testKey);
  }
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ABORT_ERR']) {
    const r = await evaluateDecisions(cfg, request, {
      fetchImpl: async () => {
        throw Object.assign(Error(testKey), { cause: { code } });
      },
    });
    expect(r.kind).toBe(code === 'ECONNREFUSED' ? 'failed' : 'unknown');
  }
  const questions = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [String(i), request.questions.yes]));
  let calls = 0;
  expect(
    (await evaluateDecisions(cfg, { ...request, questions }, {
      fetchImpl: async (_, init) => ++calls === 1 ? answer(init) : new Response('', { status: 429 }),
    })).kind,
  ).toBe('unknown');
  expect(calls).toBe(2);
});

test('Files protocol sends bytes, waits for ACTIVE and deletes once, including after poll failure', async () => {
  for (const state of ['ACTIVE', 'FAILED']) {
    const methods: string[] = [];
    const upload = uploadFileForDecision(cfg, { file: new Uint8Array([7, 8]), mime_type: 'video/mp4' }, {
      pollMs: 1,
      fetchImpl: async (url, init) => {
        methods.push(init.method!);
        if (url.includes('/upload/v1beta/')) {
          return new Response(null, { headers: { 'x-goog-upload-url': 'https://provider.invalid/session' } });
        }
        if (url.endsWith('/session')) {
          expect([...new Uint8Array(await (init.body as Blob).arrayBuffer())]).toEqual([7, 8]);
          return Response.json({ file: { name: 'files/temp', state: 'PROCESSING' } });
        }
        expect(url).toBe(cfg.base_url + '/files/temp');
        return init.method === 'GET'
          ? Response.json({ state, uri: 'https://provider.invalid/file/temp' })
          : new Response(null, { status: 204 });
      },
    });
    if (state === 'ACTIVE') {
      const handle = await upload;
      expect(handle.file_name).toBe('files/temp');
      await handle.cleanup();
      await handle.cleanup();
    } else await expect(upload).rejects.toMatchObject({ code: 'decision_file_failed' });
    expect(methods).toEqual(['POST', 'POST', 'GET', 'DELETE']);
  }
});

test('unknown usage is recorded once and identical or conflicting keys never redispatch', async () => {
  let calls = 0;
  const run = (body: unknown) =>
    evaluateForOwner(control, owner, body, 'one', {
      fetchImpl: async () => {
        calls++;
        throw Error(testKey);
      },
    });
  await expect(run(request)).rejects.toMatchObject({ status: 504, code: 'decision_outcome_unknown' });
  await expect(run(request)).rejects.toMatchObject({ status: 504 });
  await expect(run({ ...request, input: 'other' })).rejects.toMatchObject({ status: 409 });
  expect(calls).toBe(1);
  const [usage] = control.usage.listUsage(owner).entries;
  expect(usage).toMatchObject({ cost_state: 'unknown', outcome: 'unknown' });
  expect(usage.cost_minor).toBeUndefined();
});

test('locked HTTP, MCP and Bot refuse mutation and owner artifact lookup fails closed', async () => {
  const handler = createHttpHandler(control);
  const http = (path: string, body?: unknown, key?: string) =>
    handler(
      new Request('http://localhost' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-user-ref': owner, ...(key && { 'idempotency-key': key }) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  const mcp = new PersonalAssistantMcpServer(control, owner);
  const ctx = { control, owner, botRef: 'bot', threadKey: 'thread' };
  expect((await http('/v1/decisions/status'))?.status).toBe(200);
  expect((await http('/v1/decisions/evaluate', request))?.status).toBe(400);
  const artifact = control.artifacts.createArtifact(owner, {
    kind: 'document',
    sensitivity: 'private',
    title: 'Draft',
    mime: 'text/plain',
    content: { text: 'Private artifact' },
  });
  await expect(
    evaluateForOwner(control, 'foreign', {
      ...request,
      input: [{ type: 'artifact_ref', artifact_ref: artifact.artifact_ref }],
    }, 'cross'),
  ).rejects.toMatchObject({ status: 404 });
  const resolved = await evaluateForOwner(
    control,
    owner,
    { ...request, input: [{ type: 'artifact_ref', artifact_ref: artifact.artifact_ref }] },
    'art',
    {
      fetchImpl: async (_, init) => {
        expect(Buffer.from(JSON.parse(String(init.body)).input[0].inlineData.data, 'base64').toString()).toBe(
          'Private artifact',
        );
        return answer(init);
      },
    },
  );
  expect(resolved.outcome).toBe('ok');
  control.store.deviceLocked.set(owner, true);
  expect((await http('/v1/decisions/evaluate', request, 'lock'))?.status).toBe(423);
  await expect(mcp.execute(owner, { action: 'decision.evaluate', params: request, idempotency_key: 'm' })).rejects
    .toMatchObject({ status: 423 });
  expect(JSON.parse((await executeNativeTool(ctx, 'decision_evaluate', request)).content)).toMatchObject({
    status: 423,
  });
});

test('CLI and MCP discover and evaluate through the shared owner service, including @file and redacted output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'decision-cli-'));
  const mock = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(async (_: RequestInfo | URL, init?: RequestInit) => answer(init!), {
      preconnect: fetch.preconnect,
    }),
  );
  try {
    await writeFile(join(dir, 'text'), 'Read this.');
    await writeFile(join(dir, 'questions.json'), JSON.stringify(request.questions));
    const res = await executeCliArgs(
      [
        'decision',
        'evaluate',
        '--input',
        '@' + join(dir, 'text'),
        '--questions',
        '@' + join(dir, 'questions.json'),
        '--json',
      ],
      control,
      owner,
    );
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ command: 'decision.evaluate', data: { outcome: 'ok' } });
    expect(res.stdout).not.toContain(testKey);
    const status = await executeCliArgs(['decision', 'status', '--agent'], control, owner);
    expect(status.stdout).toContain('fact.ready=true');
    const blocked = await executeCliArgs(
      ['decision', 'evaluate', '--input', '@.ssh/key', '--questions', '{}', '--json'],
      control,
      owner,
    );
    expect(blocked.envelope?.error?.code).toBe('sensitive_path_blocked');
    const mcp = new PersonalAssistantMcpServer(control, owner);
    expect(mcp.search(owner, { query: 'decision.', include_live_resources: false }).actions.map((a) => a.action))
      .toContain('decision.evaluate');
    expect((await mcp.execute(owner, { action: 'decision.status' })).data).toMatchObject({ ready: true });
    expect((await mcp.execute(owner, { action: 'decision.evaluate', params: request, idempotency_key: 'rpc' })).data)
      .toMatchObject({ batches: 1 });
  } finally {
    mock.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

test('budget preflight rejects a capped workspace before preparing media and keeps uncertain spend reserved', async () => {
  const { runDecisionPasses } = await import('./routes.js');
  const cap = process.env.LARES_GATEWAY_WORKSPACE_DAILY_MINOR, currency = process.env.LARES_GATEWAY_CURRENCY;
  const prepared = async () => {
    preparations++;
    return { input: 'draft' };
  };
  let preparations = 0;
  try {
    process.env.LARES_GATEWAY_WORKSPACE_DAILY_MINOR = '0';
    process.env.LARES_GATEWAY_CURRENCY = 'USD';
    await expect(runDecisionPasses(control, owner, cfg, {}, [request.questions], prepared, {})).rejects.toMatchObject(
      { status: 402 },
    );
    expect(preparations).toBe(0);
    process.env.LARES_GATEWAY_WORKSPACE_DAILY_MINOR = '9';
    await expect(
      runDecisionPasses(control, owner, cfg, {}, [request.questions], prepared, {
        fetchImpl: async () => new Response('', { status: 503 }),
      }),
    ).rejects.toMatchObject({ status: 504 });
    const [entry] = control.usage.listUsage(owner).entries;
    expect(entry.cost_state).toBe('unknown');
    expect(control.gateway.budget.get(entry.reservation_ref!)).toMatchObject({
      held_unknown_minor: 3,
      reconcile_required: 1,
    });
  } finally {
    if (cap === undefined) delete process.env.LARES_GATEWAY_WORKSPACE_DAILY_MINOR;
    else process.env.LARES_GATEWAY_WORKSPACE_DAILY_MINOR = cap;
    if (currency === undefined) delete process.env.LARES_GATEWAY_CURRENCY;
    else process.env.LARES_GATEWAY_CURRENCY = currency;
  }
});

test('aborted processing deletes the uploaded resource and sanitizes cleanup warnings', async () => {
  const abort = new AbortController();
  const warnings: string[] = [], methods: string[] = [];
  const warn = spyOn(console, 'warn').mockImplementation((text) => {
    warnings.push(String(text));
  });
  try {
    const uploaded = uploadFileForDecision(cfg, { file: new Uint8Array([1]), mime_type: 'video/mp4' }, {
      signal: abort.signal,
      pollMs: 1,
      fetchImpl: async (url, init) => {
        methods.push(init.method!);
        if (url.includes('uploadType')) {
          return new Response(null, { headers: { 'x-goog-upload-url': 'https://provider.invalid/session' } });
        }
        if (url.endsWith('/session')) {
          abort.abort();
          return Response.json({ file: { name: 'files/temp', state: 'PROCESSING' } });
        }
        throw Error(testKey);
      },
    });
    await expect(uploaded).rejects.toMatchObject({ code: 'decision_file_unknown' });
    expect(methods).toEqual(['POST', 'POST', 'DELETE']);
    expect(warnings).toEqual([JSON.stringify({ code: 'decision_file_cleanup_failed' })]);
  } finally {
    warn.mockRestore();
  }
});

test('a received response with a broken body is unknown even when its stream reports connection refusal', async () => {
  const result = await evaluateDecisions(cfg, request, {
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(Object.assign(Error('stream'), { code: 'ECONNREFUSED' }));
          },
        }),
      ),
  });
  expect(result.kind).toBe('unknown');
});
