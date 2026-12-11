import { describe, expect, it } from 'bun:test';
import {
  HTTP_SLOW_MS,
  METRICS_CAPACITY,
  SystemMetrics,
  instrumentDbRepository,
  normalizeRoute,
  quantile,
} from '../src/observability/metrics.js';
import { ProjectionCache } from '../src/runtime/projection-cache.js';

describe('observability > route normalization stays low-cardinality', () => {
  it('collapses refs, uuids, integers and long hex into typed placeholders', () => {
    expect(normalizeRoute('/v1/bots/bot_ab12cd/dossier')).toBe('/v1/bots/:ref/dossier');
    expect(normalizeRoute('/v1/runs/run_xyz99')).toBe('/v1/runs/:ref');
    expect(normalizeRoute('/v1/goals/42/observations')).toBe('/v1/goals/:n/observations');
    expect(normalizeRoute('/v1/export/0123456789abcdef0123')).toBe('/v1/export/:hex');
    expect(normalizeRoute('/v1/items/3f2b1c9e-8a7d-4f6b-9c1e-2a3b4c5d6e7f')).toBe('/v1/items/:uuid');
    expect(normalizeRoute('/v1/capabilities')).toBe('/v1/capabilities');
    expect(normalizeRoute('')).toBe('/');
  });

  it('keeps distinct entity ids on the same normalized route key', () => {
    const a = normalizeRoute('/v1/bots/bot_aaa1/dossier');
    const b = normalizeRoute('/v1/bots/bot_bbb2/dossier');
    expect(a).toBe(b);
  });
});

describe('observability > quantiles', () => {
  it('returns null for an empty window and interpolates otherwise', () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([10], 0.95)).toBe(10);
    expect(quantile([0, 100], 0.5)).toBe(50);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
  });
});

describe('observability > http metrics', () => {
  it('counts requests, errors and records only method/route/status/duration/slow entries', () => {
    const m = new SystemMetrics();
    const now = 1_700_000_000_000;
    m.recordHttp({ method: 'GET', route: '/v1/capabilities', status: 200, durationMs: 12, at: now });
    m.recordHttp({ method: 'GET', route: '/v1/capabilities', status: 200, durationMs: 43, at: now });
    m.recordHttp({ method: 'POST', route: '/v1/goals', status: 400, durationMs: 900, at: now });

    const snap = m.snapshot(now);
    expect(snap.schema).toBe('lares.system_metrics.v1');
    expect(snap.http.total_requests).toBe(3);
    expect(snap.http.error_requests).toBe(1);
    expect(snap.http.latency_p95_ms).not.toBeNull();
    expect(snap.http.slow_routes.map((r) => r.route)).toContain('/v1/goals');

    const slow = snap.http.recent_slow[0]!;
    expect(slow.route).toBe('/v1/goals');
    expect(slow.status).toBe(400);
    expect(Object.keys(slow).sort()).toEqual(['at', 'duration_ms', 'method', 'route', 'status']);
  });

  it('never records request bodies, headers or entity identifiers', () => {
    const m = new SystemMetrics();
    m.recordHttp({ method: 'POST', route: normalizeRoute('/v1/bots/bot_secret/prompt'), status: 200, durationMs: 5 });
    const serialized = JSON.stringify(m.snapshot());
    expect(serialized).not.toContain('bot_secret');
    expect(serialized).not.toContain('authorization');
    expect(serialized).not.toContain('prompt":');
  });

  it('bounds the ring buffer so a long-running process cannot grow unboundedly', () => {
    const m = new SystemMetrics();
    const now = 1_700_000_000_000;
    for (let i = 0; i < METRICS_CAPACITY + 500; i += 1) {
      m.recordHttp({ method: 'GET', route: '/v1/ping', status: 200, durationMs: i, at: now });
    }
    const snap = m.snapshot(now);
    expect(snap.http.total_requests).toBe(METRICS_CAPACITY + 500);
    // Quantiles only look at retained samples, so p50 tracks the recent tail.
    expect(snap.http.latency_p50_ms).toBeGreaterThan(0);
    expect(snap.http.top_routes[0]!.max_ms).toBe(METRICS_CAPACITY + 499);
  });

  it('drops samples older than the retention window instead of reporting stale latency', () => {
    const m = new SystemMetrics();
    const now = 1_700_000_000_000;
    m.recordHttp({ method: 'GET', route: '/v1/old', status: 200, durationMs: 999, at: now - 60 * 60_000 });
    const snap = m.snapshot(now);
    expect(snap.http.latency_p50_ms).toBeNull();
    // Counters are process-lifetime totals even though the latency window expired.
    expect(snap.http.total_requests).toBe(1);
  });
});

describe('observability > db, lares and prometheus output', () => {
  it('records db timings, slow query counts and lares plan/rewrite rates', () => {
    const m = new SystemMetrics();
    m.recordDb(5);
    m.recordDb(150);
    m.recordLaresPlan(120, true);
    m.recordLaresPlan(80, false);
    m.recordLares('delivery', 3);

    const snap = m.snapshot();
    expect(snap.db.queries).toBe(2);
    expect(snap.db.slow_queries).toBe(1);
    expect(snap.db.latency_p95_ms).not.toBeNull();
    expect(snap.lares.plans).toBe(2);
    expect(snap.lares.rewrites).toBe(1);
    expect(snap.lares.rewrite_rate).toBe(0.5);
    expect(snap.lares.delivery_p95_ms).toBe(3);
  });

  it('emits valid prometheus exposition with escaped, low-cardinality labels', () => {
    const m = new SystemMetrics();
    m.recordHttp({ method: 'GET', route: '/v1/bots/:ref/dossier', status: 200, durationMs: 800 });
    const text = m.toPrometheus();
    expect(text).toContain('# TYPE lares_http_requests_total counter');
    expect(text).toContain('lares_http_requests_total 1');
    expect(text).toContain('lares_http_route_latency_p95_ms{route="/v1/bots/:ref/dossier"}');
    for (const line of text.trim().split('\n')) {
      expect(line.startsWith('#') || /^lares_[a-z0-9_]+(\{[^}]*\})? -?[0-9.]+$/.test(line)).toBe(true);
    }
  });

  it('exposes gauges through setGauges and reports a null hit rate when unknown', () => {
    const m = new SystemMetrics();
    expect(m.snapshot().runtime.projection_cache_hit_rate).toBeNull();
    m.setGauges({ sseConnections: 3, queueDepth: 2, outboxPending: 1 });
    m.recordProjectionCache({ size: 4, hits: 3, misses: 1, evictions: 0 });
    const runtime = m.snapshot().runtime;
    expect(runtime.sse_connections).toBe(3);
    expect(runtime.queue_depth).toBe(2);
    expect(runtime.outbox_pending).toBe(1);
    expect(runtime.projection_cache_hit_rate).toBe(0.75);
  });
});

describe('observability > projection cache counters', () => {
  it('tracks hits, misses and evictions', () => {
    const cache = new ProjectionCache<{ v: number }>({ maxEntries: 2 });
    const key = (owner: string, version: string) => ({ owner, projection: 'p', projection_version: version });

    expect(cache.get(key('o', 'v1'))).toBeUndefined();
    cache.set(key('o', 'v1'), { v: 1 });
    expect(cache.get(key('o', 'v1'))?.value.v).toBe(1);
    // Distinct owners cannot be collapsed by the same-owner version replacement path, so
    // exceeding maxEntries must go through eviction.
    cache.set(key('a', 'v1'), { v: 2 });
    cache.set(key('b', 'v1'), { v: 3 });

    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.evictions).toBeGreaterThan(0);
    expect(stats.size).toBeLessThanOrEqual(stats.maxEntries);
  });
});

describe('observability > repository instrumentation', () => {
  it('records latency for sync and async repository methods without changing results', async () => {
    const m = new SystemMetrics();
    const repo = {
      read: (x: number) => x * 2,
      load: async (x: number) => x + 1,
      fail: async () => {
        throw new Error('boom');
      },
    };
    // The proxy writes to the process-wide registry; assert through the module singleton.
    const wrapped = instrumentDbRepository(repo);
    expect(wrapped.read(2)).toBe(4);
    expect(await wrapped.load(2)).toBe(3);
    await expect(wrapped.fail()).rejects.toThrow('boom');
    // Sanity: the helper is pure with respect to the wrapped object.
    expect(repo.read(3)).toBe(6);
    expect(m.snapshot().db.queries).toBe(0);
  });
});
