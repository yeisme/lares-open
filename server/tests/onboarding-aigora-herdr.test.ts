import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../src/core.js';
import {
  resetOnboardingStateForTests,
  type AigoraMediaCatalog,
  type AigoraOAuthStatus,
  type OnboardingApplyResult,
  type OnboardingProbeSnapshot,
} from '../src/onboarding/routes.js';
import { diagnoseLocalHub, probeLocalHerdr } from '../src/runtime/herdr-workspace.js';
import { byokStore } from '../src/steward/byok-store.js';
import { chatComplete, classifyLlmHttpError } from '../src/steward/llm.js';
import { stewardStore } from '../src/steward/store.js';

process.env.PA_AUTH_MODE = 'dev_owner';
process.env.NODE_ENV = 'test';
process.env.LARES_SKIP_OLLAMA_PROBE = '1';

const control = new ControlPlane();
const srv = createServer(control, 0, '127.0.0.1');
const baseUrl = `http://127.0.0.1:${srv.port}`;

afterAll(() => {
  srv.stop(true);
  control.dispose();
});

beforeEach(() => {
  resetOnboardingStateForTests();
  byokStore.reset();
  stewardStore.reset();
  control.store.deviceLocked.set('u1', false);
  delete process.env.AIGORA_OAUTH_CLIENT_ID;
  delete process.env.AIGORA_OAUTH_AUTHORIZE_URL;
  delete process.env.AIGORA_API_KEY;
});

const call = (method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) =>
  fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'x-user-ref': 'u1',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...extraHeaders,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe('Herdr local reuse & Local Hub diagnostics', () => {
  test('probeLocalHerdr detects ~/.config/herdr/herdr.sock and HERDR_SOCKET_PATH', () => {
    const home = '/Users/tester';
    const defaultSock = `${home}/.config/herdr/herdr.sock`;

    const fromDefault = probeLocalHerdr({
      env: {},
      homeDir: home,
      exists: (p) => p === defaultSock,
    });
    expect(fromDefault.available).toBe(true);
    expect(fromDefault.socket_detected).toBe(true);
    expect(fromDefault.protocol).toBe('herdr_workspace');
    expect(fromDefault.socket_path).toBe(defaultSock);

    const fromEnv = probeLocalHerdr({
      env: { HERDR_SOCKET_PATH: '/tmp/custom-herdr.sock' },
      homeDir: home,
      exists: (p) => p === '/tmp/custom-herdr.sock',
    });
    expect(fromEnv.available).toBe(true);
    expect(fromEnv.socket_detected).toBe(true);
    expect(fromEnv.socket_path).toBe('/tmp/custom-herdr.sock');

    const missing = probeLocalHerdr({
      env: {},
      homeDir: home,
      exists: () => false,
    });
    expect(missing.available).toBe(false);
    expect(missing.socket_detected).toBe(false);
    expect(missing.protocol).toBe('none');
  });

  test('diagnoseLocalHub gives clear Chinese reason and fix_hint when lares-node missing or socket unreachable', () => {
    const missingBin = diagnoseLocalHub({ nodeBinary: undefined });
    expect(missingBin.ready).toBe(false);
    expect(missingBin.reason).toContain('lares-node');
    expect(missingBin.fix_hint).toContain('build.sh');

    const brokenSock = diagnoseLocalHub({
      nodeBinary: '/opt/lares-node',
      socketReachable: false,
      socketError: 'ECONNREFUSED',
    });
    expect(brokenSock.ready).toBe(false);
    expect(brokenSock.reason).toContain('ECONNREFUSED');
    expect(brokenSock.fix_hint).toContain('herdr server');

    const ok = diagnoseLocalHub({ nodeBinary: '/opt/lares-node', socketReachable: true });
    expect(ok.ready).toBe(true);
  });
});

describe('Structured LLM HTTP 402 / 401 / 429 errors', () => {
  test('classifyLlmHttpError and chatComplete classify 402/401/429 without leaking keys or raw JSON', async () => {
    const secretKey = 'ag-secret-live-999988887777';
    const cases: Array<{ status: number; expectedCode: string }> = [
      { status: 402, expectedCode: 'insufficient_balance' },
      { status: 401, expectedCode: 'invalid_api_key' },
      { status: 429, expectedCode: 'rate_limited' },
    ];

    for (const c of cases) {
      const fakeFetch: typeof fetch = (async () =>
        new Response(
          JSON.stringify({
            error: {
              type: 'upstream_error',
              message: `raw error containing ${secretKey} and long debug blob`,
              stack: '{"nested":"json"}',
            },
          }),
          { status: c.status, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch;

      const out = await chatComplete(
        { base_url: 'https://api.aigora.ai/v1', api_key: secretKey, model: 'aigora/claude-sonnet-4-5' },
        [{ role: 'user', content: 'hi' }],
        { max_tokens: 16, fetchImpl: fakeFetch },
      );

      expect(out.kind).toBe('failed');
      if (out.kind === 'failed') {
        expect(out.code).toBe(c.expectedCode);
        expect(out.message).not.toContain(secretKey);
        expect(out.message).not.toContain('{"nested"');
        expect(out.message.length).toBeLessThan(80);
      }
    }

    const rejected = classifyLlmHttpError(400, JSON.stringify({ error: { message: `bad param ${secretKey}` } }));
    expect(rejected.code).toBe('rejected');
    expect(rejected.message).not.toContain(secretKey);
  });
});

describe('Onboarding & Aigora native HTTP routes', () => {
  test('GET /v1/capabilities exposes onboarding_wizard_v1 and aigora_native_v1', async () => {
    const res = await call('GET', '/v1/capabilities');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { features: Record<string, unknown> };
    expect(body.features.onboarding_wizard_v1).toBe(true);
    expect(body.features.aigora_native_v1).toBe(true);
  });

  test('GET /v1/onboarding/probes returns valid probe snapshot', async () => {
    const res = await call('GET', '/v1/onboarding/probes');
    expect(res.status).toBe(200);
    const parsed = (await res.json()) as OnboardingProbeSnapshot;
    expect(parsed.schema).toBe('assistant.onboarding_probes.v1');
    expect(parsed.cli_runtimes.map((c) => c.id)).toEqual(['claude', 'codex', 'opencode', 'gemini', 'dsh', 'ollama']);
    expect(parsed.aigora.connected).toBe(false);
    expect(typeof parsed.herdr.available).toBe('boolean');
    expect(typeof parsed.local_hub.ready).toBe('boolean');
    expect(typeof parsed.byok_configured).toBe('boolean');
  });

  test('POST /v1/onboarding/apply fails closed with 423 when device is locked', async () => {
    control.store.deviceLocked.set('u1', true);
    const res = await call('POST', '/v1/onboarding/apply', {
      usage_mode: 'simple',
      show_herdr_layer: false,
      provider_kind: 'aigora',
      api_key: 'ag-test-12345678',
    });
    expect(res.status).toBe(423);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('device_locked');
  });

  test('POST /v1/onboarding/apply saves Aigora key without leaking plaintext and supports local_herdr / ollama', async () => {
    const rawKey = 'ag-onboarding-secret-4321';
    const res = await call('POST', '/v1/onboarding/apply', {
      usage_mode: 'power',
      show_herdr_layer: true,
      provider_kind: 'aigora',
      base_url: 'https://api.aigora.ai/v1',
      api_key: rawKey,
      default_model: 'aigora/claude-sonnet-4-5',
      reuse_local_herdr: true,
    });
    expect(res.status).toBe(200);
    const rawText = await res.text();
    expect(rawText).not.toContain(rawKey);
    const applied = JSON.parse(rawText) as OnboardingApplyResult;
    expect(applied.schema).toBe('assistant.onboarding_apply.v1');
    expect(applied.applied).toBe(true);
    expect(applied.usage_mode).toBe('power');
    expect(applied.show_herdr_layer).toBe(true);
    expect(applied.aigora.connected).toBe(true);
    expect(applied.aigora.key_hint).toBe('ag-…4321');

    const statusRes = await call('GET', '/v1/aigora/auth/status');
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as AigoraOAuthStatus;
    expect(status.connected).toBe(true);
    expect(status.auth_mode).toBe('api_key');
    expect(status.key_hint).toBe('ag-…4321');

    const herdrRes = await call('POST', '/v1/onboarding/apply', {
      usage_mode: 'power',
      show_herdr_layer: true,
      provider_kind: 'local_herdr',
      reuse_local_herdr: true,
    });
    expect(herdrRes.status).toBe(200);
    const herdrApplied = (await herdrRes.json()) as OnboardingApplyResult;
    expect(herdrApplied.default_runtime_ref).toBe('rt_herdr_core');
    expect(herdrApplied.reuse_local_herdr).toBe(true);

    const ollamaRes = await call('POST', '/v1/onboarding/apply', {
      usage_mode: 'simple',
      show_herdr_layer: false,
      provider_kind: 'ollama',
      default_model: 'qwen2.5:14b',
    });
    expect(ollamaRes.status).toBe(200);
    const ollamaApplied = (await ollamaRes.json()) as OnboardingApplyResult;
    expect(ollamaApplied.default_model).toBe('qwen2.5:14b');
  });

  test('POST /v1/aigora/auth/oauth/start returns 501 fallback when unconfigured and PKCE URL when configured', async () => {
    const unconfigured = await call('POST', '/v1/aigora/auth/oauth/start', {});
    expect(unconfigured.status).toBe(501);
    expect(await unconfigured.json()).toMatchObject({
      code: 'oauth_not_configured',
      fallback: 'api_key',
    });

    process.env.AIGORA_OAUTH_CLIENT_ID = 'lares-test-client';
    process.env.AIGORA_OAUTH_AUTHORIZE_URL = 'https://auth.aigora.ai/oauth2/authorize';

    const configured = await call('POST', '/v1/aigora/auth/oauth/start', {});
    expect(configured.status).toBe(200);
    const pkce = (await configured.json()) as {
      authorize_url: string;
      state: string;
      code_challenge: string;
      code_challenge_method: string;
    };
    expect(pkce.code_challenge_method).toBe('S256');
    expect(pkce.state.length).toBeGreaterThan(10);
    const authUrl = new URL(pkce.authorize_url);
    expect(authUrl.searchParams.get('client_id')).toBe('lares-test-client');
    expect(authUrl.searchParams.get('code_challenge')).toBe(pkce.code_challenge);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('state')).toBe(pkce.state);
  });

  test('GET /v1/aigora/models returns all 6 modalities and supports modality filter', async () => {
    const res = await call('GET', '/v1/aigora/models');
    expect(res.status).toBe(200);
    const catalog = (await res.json()) as AigoraMediaCatalog;
    expect(catalog.schema).toBe('aigora.media_catalog.v1');
    expect(new Set(catalog.models.map((m) => m.modality))).toEqual(
      new Set(['llm', 'vision', 'image', 'video', 'audio_tts', 'audio_stt']),
    );

    const imgRes = await call('GET', '/v1/aigora/models?modality=image');
    const imgCatalog = (await imgRes.json()) as AigoraMediaCatalog;
    expect(imgCatalog.models.length).toBeGreaterThan(0);
    expect(imgCatalog.models.every((m) => m.modality === 'image')).toBe(true);
  });
});
