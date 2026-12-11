import { afterAll, describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { instrumentRequest } from '../src/http/responses.js';
import { systemMetrics } from '../src/observability/metrics.js';

const owner = 'yeisme';
const cp = createSeededControlPlane(new FakeHermesAdapter(), owner);
cp.fakeReplyDelayMs = null;
const server = createServer(cp, 0, '127.0.0.1');
const baseUrl = `http://127.0.0.1:${server.port}`;

afterAll(() => {
  server.stop(true);
});

describe('system metrics endpoint', () => {
  test('serves a JSON snapshot with the documented schema', async () => {
    systemMetrics.reset();
    const res = await fetch(`${baseUrl}/v1/system/metrics`, { headers: { 'x-user-ref': owner } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.schema).toBe('lares.system_metrics.v1');
    expect(typeof body.uptime_sec).toBe('number');
    expect(body.process).toBeDefined();
    expect(body.http).toBeDefined();
    expect(body.db).toBeDefined();
    expect(body.runtime).toBeDefined();
    expect(body.lares).toBeDefined();
  });

  test('serves prometheus text exposition when asked', async () => {
    systemMetrics.reset();
    const res = await fetch(`${baseUrl}/v1/system/metrics?format=prometheus`, { headers: { 'x-user-ref': owner } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    expect(text).toContain('# TYPE lares_http_requests_total counter');
    expect(text).toContain('lares_memory_rss_mb');
  });

  test('attaches Server-Timing to /v1 responses and exposes it cross-origin', async () => {
    systemMetrics.reset();
    const res = await fetch(`${baseUrl}/v1/capabilities`, { headers: { 'x-user-ref': owner } });
    expect(res.status).toBe(200);
    const timing = res.headers.get('server-timing');
    expect(timing).toMatch(/^total;dur=\d+(\.\d+)?$/);
    expect(res.headers.get('access-control-expose-headers') ?? '').toContain('Server-Timing');
  });

  test('records the completed request in the metrics registry by normalized route', async () => {
    systemMetrics.reset();
    await fetch(`${baseUrl}/v1/capabilities`, { headers: { 'x-user-ref': owner } });
    const snap = systemMetrics.snapshot();
    expect(snap.http.total_requests).toBeGreaterThan(0);
    const routes = snap.http.top_routes.map((r) => r.route);
    expect(routes).toContain('/v1/capabilities');
    // No raw owner ref or entity id may leak into the route table.
    expect(routes.some((r) => r.includes(owner))).toBe(false);
  });

  test('does not record static asset traffic into the route table', async () => {
    systemMetrics.reset();
    await fetch(`${baseUrl}/healthz`);
    const snap = systemMetrics.snapshot();
    expect(snap.http.total_requests).toBe(0);
  });

  test('readyz reports a performance check without changing ready semantics', async () => {
    const res = await fetch(`${baseUrl}/readyz`, { headers: { 'x-user-ref': owner } });
    expect([200]).toContain(res.status);
    const body = (await res.json()) as { status: string; checks: Record<string, unknown> };
    expect(['ready', 'degraded', 'blocked']).toContain(body.status);
    expect(body.checks.performance).toBeDefined();
    const perf = body.checks.performance as { status: string };
    expect(['ready', 'degraded']).toContain(perf.status);
  });

  test('leaks no credentials, prompts or owner identifiers in either format', async () => {
    systemMetrics.reset();
    await fetch(`${baseUrl}/v1/capabilities`, { headers: { 'x-user-ref': owner, authorization: 'Bearer topsecret-token' } });
    const json = await (await fetch(`${baseUrl}/v1/system/metrics`, { headers: { 'x-user-ref': owner } })).text();
    const prom = await (await fetch(`${baseUrl}/v1/system/metrics?format=prometheus`, { headers: { 'x-user-ref': owner } })).text();
    for (const payload of [json, prom]) {
      expect(payload).not.toContain('topsecret-token');
      expect(payload).not.toContain('authorization');
      expect(payload).not.toContain('eyJ');
    }
  });

  test('passes through undefined response on WebSocket upgrade without throwing and records 101', async () => {
    systemMetrics.reset();
    const req = new Request(`${baseUrl}/v1/fleet/terminals/thr_1/stream`, {
      headers: { upgrade: 'websocket' },
    });
    const out = await instrumentRequest(req, async () => undefined);
    expect(out).toBeUndefined();
    const snap = systemMetrics.snapshot();
    expect(snap.http.total_requests).toBe(1);
    expect(snap.http.top_routes.map((r) => r.route)).toContain('/v1/fleet/terminals/:ref/stream');
  });
});
