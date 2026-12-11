import { verticalModuleFlag } from './helpers/vertical-modules.js';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer } from '../src/core.js';
import { resetOnboardingStateForTests } from '../src/onboarding/routes.js';
import type { PlanStepDriver } from '../src/plans/step-driver.js';

const ENV_KEYS = [
  'LARES_SERVE_STATIC',
  'LARES_CORS_ORIGINS',
  'WEB_DIST_DIR',
  'AIGORA_API_KEY',
  'AIGORA_BASE_URL',
  'LARES_AIGORA_API_KEY',
  'LARES_AIGORA_BASE_URL',
  'AIGORA_OAUTH_CLIENT_ID',
  'AIGORA_OAUTH_AUTHORIZE_URL',
  'AIGORA_OAUTH_TOKEN_URL',
  'AIGORA_OAUTH_REDIRECT_URI',
] as const;

const savedEnv: Record<string, string | undefined> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

function restoreEnv(): void {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

describe('Headless mode, CORS allowlist, /readyz, Aigora routes & Plan step approval', () => {
  let tmpWebDir: string;
  let cp: ControlPlane;
  let srv: ReturnType<typeof createServer>;
  let mockUpstream: ReturnType<typeof Bun.serve>;
  const owner = 'owner_w4a';

  beforeAll(() => {
    tmpWebDir = mkdtempSync(join(tmpdir(), 'lares-web-dist-'));
    writeFileSync(join(tmpWebDir, 'index.html'), '<!doctype html><html><body>lares-web</body></html>');

    mockUpstream = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === '/oauth/token' && req.method === 'POST') {
          const text = await req.text();
          const params = new URLSearchParams(text);
          if (params.get('code') === 'good_code' && params.get('code_verifier')) {
            return Response.json({ access_token: 'aigora_oauth_tok_1234567890', expires_in: 3600 });
          }
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        if (u.pathname === '/v1/images/generations' && req.method === 'POST') {
          return Response.json({
            id: 'uop_img_001',
            status: 'succeeded',
            data: [{ url: 'https://cdn.aigora.example/img_001.png' }],
          });
        }
        if (u.pathname === '/v1/audio/transcriptions' && req.method === 'POST') {
          return Response.json({ text: '你好 Lares 控制面' });
        }
        return Response.json({ error: 'not_found' }, { status: 404 });
      },
    });

    cp = new ControlPlane();
    srv = createServer(cp, 0);
  });

  afterEach(() => {
    restoreEnv();
    resetOnboardingStateForTests();
    cp.store.killSwitches.runtime = false;
    cp.store.killSwitches.writer = false;
  });

  afterAll(() => {
    restoreEnv();
    srv.stop();
    mockUpstream.stop();
    rmSync(tmpWebDir, { recursive: true, force: true });
  });

  const baseUrl = () => `http://127.0.0.1:${srv.port}`;

  test('LARES_SERVE_STATIC=false disables static serving and returns 404 JSON on non-API routes', async () => {
    process.env.WEB_DIST_DIR = tmpWebDir;
    delete process.env.LARES_SERVE_STATIC;

    const staticOk = await fetch(`${baseUrl()}/`);
    expect(staticOk.status).toBe(200);
    expect(await staticOk.text()).toContain('lares-web');

    process.env.LARES_SERVE_STATIC = 'false';
    const headlessRoot = await fetch(`${baseUrl()}/`);
    expect(headlessRoot.status).toBe(404);
    const rootJson = (await headlessRoot.json()) as { error: string };
    expect(rootJson.error).toBe('not_found');

    process.env.LARES_SERVE_STATIC = '0';
    const headlessPage = await fetch(`${baseUrl()}/dashboard`);
    expect(headlessPage.status).toBe(404);
    expect(((await headlessPage.json()) as { error: string }).error).toBe('not_found');

    // Health and API routes continue to work in headless mode
    const health = await fetch(`${baseUrl()}/healthz`);
    expect(health.status).toBe(200);
  });

  test('/readyz returns 200 with persistence when ready and 503 when blocked', async () => {
    const okRes = await fetch(`${baseUrl()}/readyz`);
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { status: string; persistence: string; checks: { persistence: { status: string } } };
    expect(['ready', 'degraded']).toContain(okBody.status);
    expect(okBody.persistence).toBe(cp.runtime.persistence);
    expect(okBody.checks.persistence.status).toBe('ready');

    cp.store.killSwitches.runtime = true;
    const blockedRes = await fetch(`${baseUrl()}/readyz`);
    expect(blockedRes.status).toBe(503);
    const blockedBody = (await blockedRes.json()) as { status: string; persistence: string };
    expect(blockedBody.status).toBe('blocked');
    expect(blockedBody.persistence).toBe(cp.runtime.persistence);
  });

  test('LARES_CORS_ORIGINS enforces comma-separated allowlist and preserves wildcard when unset', async () => {
    delete process.env.LARES_CORS_ORIGINS;
    const defaultRes = await fetch(`${baseUrl()}/healthz`, { headers: { Origin: 'https://random.example' } });
    expect(defaultRes.headers.get('access-control-allow-origin')).toBe('*');

    process.env.LARES_CORS_ORIGINS = 'https://app.lares.dev, http://localhost:5173';

    const allowedPreflight = await fetch(`${baseUrl()}/v1/capabilities`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.lares.dev' },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe('https://app.lares.dev');
    expect(allowedPreflight.headers.get('access-control-allow-credentials')).toBe('true');

    const deniedPreflight = await fetch(`${baseUrl()}/v1/capabilities`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    });
    expect(deniedPreflight.status).toBe(403);
    expect(deniedPreflight.headers.get('access-control-allow-origin')).toBeNull();

    const deniedGet = await fetch(`${baseUrl()}/healthz`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(deniedGet.status).toBe(200);
    expect(deniedGet.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('Aigora media routes fail closed (401) without key and succeed end-to-end with configured gateway', async () => {
    using flag = verticalModuleFlag('1');
    delete process.env.AIGORA_API_KEY;
    delete process.env.LARES_AIGORA_API_KEY;

    const unauthGen = await fetch(`${baseUrl()}/v1/aigora/media/generate`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'image', prompt: 'sunrise over mountains' }),
    });
    expect(unauthGen.status).toBe(401);
    const unauthGenBody = (await unauthGen.json()) as { error: { code: string } };
    expect(unauthGenBody.error.code).toBe('authentication_required');

    const unauthStt = await fetch(`${baseUrl()}/v1/aigora/media/stt`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'audio/webm' },
      body: new Uint8Array([1, 2, 3, 4]),
    });
    expect(unauthStt.status).toBe(401);

    // Configure Aigora upstream pointing at local mock server
    process.env.AIGORA_BASE_URL = `http://127.0.0.1:${mockUpstream.port}/v1`;
    process.env.AIGORA_API_KEY = 'sk-aigora-test-key-0001';

    const genRes = await fetch(`${baseUrl()}/v1/aigora/media/generate`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'image', prompt: 'minimalist desk setup' }),
    });
    expect(genRes.status).toBe(201);
    const job = (await genRes.json()) as { job_id: string; status: string; outputs: Array<{ url: string }> };
    expect(job.job_id.startsWith('amj_')).toBe(true);
    expect(job.status).toBe('succeeded');
    expect(job.outputs[0]?.url).toBe('https://cdn.aigora.example/img_001.png');

    const getRes = await fetch(`${baseUrl()}/v1/aigora/media/jobs/${encodeURIComponent(job.job_id)}`, {
      headers: { 'x-user-ref': owner },
    });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as { job_id: string; status: string };
    expect(fetched.job_id).toBe(job.job_id);
    expect(fetched.status).toBe('succeeded');

    const archiveRes = await fetch(`${baseUrl()}/v1/aigora/media/archive`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ job_id: job.job_id, collection: 'AI 创作' }),
    });
    expect(archiveRes.status).toBe(200);
    const archived = (await archiveRes.json()) as { artifact_refs: string[] };
    expect(archived.artifact_refs.length).toBe(1);
    expect(cp.store.artifacts.get(archived.artifact_refs[0]!)).toBeDefined();

    const sttRes = await fetch(`${baseUrl()}/v1/aigora/media/stt`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'audio/webm' },
      body: new Uint8Array([9, 8, 7, 6]),
    });
    expect(sttRes.status).toBe(200);
    expect(((await sttRes.json()) as { text: string }).text).toBe('你好 Lares 控制面');
  });

  test('POST /v1/aigora/auth/oauth/callback validates state and completes PKCE token exchange', async () => {
    process.env.AIGORA_OAUTH_CLIENT_ID = 'lares_client_1';
    process.env.AIGORA_OAUTH_AUTHORIZE_URL = `http://127.0.0.1:${mockUpstream.port}/oauth/authorize`;
    process.env.AIGORA_OAUTH_TOKEN_URL = `http://127.0.0.1:${mockUpstream.port}/oauth/token`;
    process.env.AIGORA_OAUTH_REDIRECT_URI = 'http://127.0.0.1:4173/auth/aigora/callback';

    const badState = await fetch(`${baseUrl()}/v1/aigora/auth/oauth/callback`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'good_code', state: 'nonexistent_state' }),
    });
    expect(badState.status).toBe(400);

    const startRes = await fetch(`${baseUrl()}/v1/aigora/auth/oauth/start`, {
      method: 'POST',
      headers: { 'x-user-ref': owner },
    });
    expect(startRes.status).toBe(200);
    const { state } = (await startRes.json()) as { state: string };

    const cbRes = await fetch(`${baseUrl()}/v1/aigora/auth/oauth/callback`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'good_code', state }),
    });
    expect(cbRes.status).toBe(200);
    const cbBody = (await cbRes.json()) as { connected: boolean; auth_mode: string };
    expect(cbBody.connected).toBe(true);
    expect(cbBody.auth_mode).toBe('oauth2_pkce');

    const statusRes = await fetch(`${baseUrl()}/v1/aigora/auth/status`, {
      headers: { 'x-user-ref': owner },
    });
    const statusBody = (await statusRes.json()) as { connected: boolean; auth_mode: string };
    expect(statusBody.connected).toBe(true);
    expect(statusBody.auth_mode).toBe('oauth2_pkce');
  });

  test('POST /v1/plans/:id/steps/:stepId/approval resolves Tier 2 approval (approved & denied)', async () => {
    const driver: PlanStepDriver = {
      async dispatch({ step, approved }) {
        if (/deploy|delete/i.test(step.title) && !approved) {
          return { status: 'awaiting_approval', message: 'Needs human confirmation' };
        }
        return { status: 'done', evidence: `verified ${step.step_id}` };
      },
    };
    const planCp = new ControlPlane();
    planCp.plans.setStepDriver(driver);
    const planSrv = createServer(planCp, 0);
    try {
      const pBase = `http://127.0.0.1:${planSrv.port}`;
      const createRes = await fetch(`${pBase}/v1/plans`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({
          thread_key: 'bot:t_approve',
          owner_ref: owner,
          title: 'Tier 2 approval HTTP flow',
          cli_adapter: { runtime_ref: 'rt_herdr_core', kind: 'herdr_core', plan_support: 'orchestrated' },
          markdown: 'body',
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { plan_ref: string; etag: string };

      const propRes = await fetch(`${pBase}/v1/plans/${encodeURIComponent(created.plan_ref)}`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({ steps: [{ step_id: 'step_deploy', title: 'Deploy release', status: 'pending' }] }),
      });
      expect(propRes.status).toBe(200);
      const proposed = (await propRes.json()) as { etag: string };

      const approvePlanRes = await fetch(`${pBase}/v1/plans/${encodeURIComponent(created.plan_ref)}/approve`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'if-match': proposed.etag },
        body: JSON.stringify({}),
      });
      expect(approvePlanRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 25));

      const pausedRes = await fetch(`${pBase}/v1/plans/${encodeURIComponent(created.plan_ref)}`, {
        headers: { 'x-user-ref': owner },
      });
      const paused = (await pausedRes.json()) as { status: string; steps: Array<{ step_id: string; status: string }> };
      expect(paused.status).toBe('executing');
      expect(paused.steps[0]?.status).toBe('blocked');

      // Invalid decision -> 400
      const badDecision = await fetch(
        `${pBase}/v1/plans/${encodeURIComponent(created.plan_ref)}/steps/step_deploy/approval`,
        {
          method: 'POST',
          headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'maybe' }),
        },
      );
      expect(badDecision.status).toBe(400);

      // Approved -> completes plan
      const stepApproveRes = await fetch(
        `${pBase}/v1/plans/${encodeURIComponent(created.plan_ref)}/steps/step_deploy/approval`,
        {
          method: 'POST',
          headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'approved' }),
        },
      );
      expect(stepApproveRes.status).toBe(200);
      const done = (await stepApproveRes.json()) as { status: string; steps: Array<{ status: string }> };
      expect(done.status).toBe('completed');
      expect(done.steps[0]?.status).toBe('completed');

      // Second plan to verify denied -> reconciling
      const create2 = await fetch(`${pBase}/v1/plans`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({
          thread_key: 'bot:t_deny',
          owner_ref: owner,
          title: 'Tier 2 deny HTTP flow',
          cli_adapter: { runtime_ref: 'rt_herdr_core', kind: 'herdr_core', plan_support: 'orchestrated' },
          markdown: 'body',
        }),
      });
      const created2 = (await create2.json()) as { plan_ref: string };
      const prop2 = await fetch(`${pBase}/v1/plans/${encodeURIComponent(created2.plan_ref)}`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({ steps: [{ step_id: 'step_drop', title: 'Delete data', status: 'pending' }] }),
      });
      const proposed2 = (await prop2.json()) as { etag: string };
      await fetch(`${pBase}/v1/plans/${encodeURIComponent(created2.plan_ref)}/approve`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'if-match': proposed2.etag },
        body: JSON.stringify({}),
      });
      await new Promise((r) => setTimeout(r, 25));

      const denyRes = await fetch(
        `${pBase}/v1/plans/${encodeURIComponent(created2.plan_ref)}/steps/step_drop/approval`,
        {
          method: 'POST',
          headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
          body: JSON.stringify({ decision: 'denied' }),
        },
      );
      expect(denyRes.status).toBe(200);
      const reconciled = (await denyRes.json()) as { status: string; steps: Array<{ status: string }> };
      expect(reconciled.status).toBe('reconciling');
      expect(reconciled.steps[0]?.status).toBe('failed');
    } finally {
      planSrv.stop();
    }
  });
});
