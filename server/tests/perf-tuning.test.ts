import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { ControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb, resolvePostgresPoolConfig } from '../src/db/client.js';
import { ensurePerformanceIndexes, migrateAssistantDb } from '../src/db/migrate.js';
import {
  computeWeakEtag,
  etagMatches,
  HTTP_DURATION_BUCKETS,
  httpPerfMetrics,
} from '../src/http/responses.js';

describe('Wave 4B performance tuning', () => {
  let cp: ControlPlane;
  let srv: ReturnType<typeof createServer>;
  const owner = 'owner_w4b_perf';

  beforeAll(() => {
    cp = new ControlPlane();
    srv = createServer(cp, 0);
  });

  afterAll(() => {
    srv.stop();
  });

  const baseUrl = () => `http://127.0.0.1:${srv.port}`;

  test('resolvePostgresPoolConfig honors PG_POOL_MAX, PG_IDLE_TIMEOUT_MS, PG_CONNECT_TIMEOUT_MS and defaults', () => {
    const defaults = resolvePostgresPoolConfig({});
    expect(defaults.max).toBe(20);
    expect(defaults.idleTimeoutMs).toBe(30_000);
    expect(defaults.connectTimeoutMs).toBe(5_000);
    expect(defaults.idle_timeout).toBe(30);
    expect(defaults.connect_timeout).toBe(5);

    const custom = resolvePostgresPoolConfig({
      PG_POOL_MAX: '40',
      PG_IDLE_TIMEOUT_MS: '45000',
      PG_CONNECT_TIMEOUT_MS: '7500',
    });
    expect(custom.max).toBe(40);
    expect(custom.idleTimeoutMs).toBe(45_000);
    expect(custom.connectTimeoutMs).toBe(7_500);
    expect(custom.idle_timeout).toBe(45);
    expect(custom.connect_timeout).toBe(8);

    const legacy = resolvePostgresPoolConfig({
      PA_DB_POOL_MAX: '12',
      PA_DB_CONNECT_TIMEOUT_SECONDS: '9',
    });
    expect(legacy.max).toBe(12);
    expect(legacy.connectTimeoutMs).toBe(9_000);
    expect(legacy.connect_timeout).toBe(9);
  });

  test('DB composite performance indexes are created idempotently on PGlite', async () => {
    const { db, close } = await createPgliteAssistantDb(':memory:');
    try {
      await migrateAssistantDb(db);
      // Re-running migration and index creation must be completely idempotent.
      await migrateAssistantDb(db);
      await ensurePerformanceIndexes(db);

      const rows = (await db.execute(
        sql`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`,
      )) as unknown as Array<{ indexname: string }>;
      const indexNames = new Set(rows.map((r) => r.indexname));

      expect(indexNames.has('assistant_agent_plans_status_updated_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_agent_plans_owner_status_updated_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_task_completion_stats_created_status_idx')).toBe(true);
      expect(indexNames.has('assistant_task_completion_stats_owner_completed_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_staged_runs_created_team_idx')).toBe(true);
      expect(indexNames.has('assistant_runs_status_updated_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_runs_owner_status_updated_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_events_owner_seq_desc_idx')).toBe(true);
      expect(indexNames.has('assistant_events_owner_occurred_desc_idx')).toBe(true);
    } finally {
      await close();
    }
  });

  test('computeWeakEtag and etagMatches implement weak ETag comparison', () => {
    const tag1 = computeWeakEtag('{"ok":true}');
    const tag2 = computeWeakEtag('{"ok":true}');
    const tag3 = computeWeakEtag('{"ok":false}');
    expect(tag1).toMatch(/^W\/"[0-9a-f]{16}"$/);
    expect(tag1).toBe(tag2);
    expect(tag1).not.toBe(tag3);

    expect(etagMatches(tag1, tag1)).toBe(true);
    expect(etagMatches(tag1.slice(2), tag1)).toBe(true);
    expect(etagMatches(`"other", ${tag1}`, tag1)).toBe(true);
    expect(etagMatches('*', tag1)).toBe(true);
    expect(etagMatches(tag3, tag1)).toBe(false);
    expect(etagMatches(null, tag1)).toBe(false);
  });

  test('high-frequency read-only GET JSON routes emit weak ETag and return 304 on If-None-Match', async () => {
    const endpoints = ['/v1/plans', '/v1/stats/tasks', '/v1/aigora/auth/status'];
    for (const path of endpoints) {
      const first = await fetch(`${baseUrl()}${path}`, {
        headers: { 'x-user-ref': owner },
      });
      expect(first.status).toBe(200);
      const etag = first.headers.get('etag');
      expect(etag).toBeTruthy();
      expect(etag!.startsWith('W/"')).toBe(true);

      const second = await fetch(`${baseUrl()}${path}`, {
        headers: { 'x-user-ref': owner, 'if-none-match': etag! },
      });
      expect(second.status).toBe(304);
      expect(second.headers.get('etag')).toBe(etag);
      expect(await second.text()).toBe('');
    }
  });

  test('/metrics exposes lares_http_request_duration_seconds histogram and lares_sse_active_connections gauge', async () => {
    httpPerfMetrics.reset();

    const planRes = await fetch(`${baseUrl()}/v1/plans`, {
      headers: { 'x-user-ref': owner },
    });
    expect(planRes.status).toBe(200);

    const metricsRes = await fetch(`${baseUrl()}/metrics`);
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers.get('content-type')).toContain('text/plain');
    const text = await metricsRes.text();

    expect(text).toContain('# TYPE lares_http_request_duration_seconds histogram');
    for (const le of HTTP_DURATION_BUCKETS) {
      expect(text).toContain(
        `lares_http_request_duration_seconds_bucket{route_group="/v1/plans",method="GET",status="200",le="${le}"}`,
      );
    }
    expect(text).toContain(
      'lares_http_request_duration_seconds_bucket{route_group="/v1/plans",method="GET",status="200",le="+Inf"} 1',
    );
    expect(text).toContain(
      'lares_http_request_duration_seconds_sum{route_group="/v1/plans",method="GET",status="200"}',
    );
    expect(text).toContain(
      'lares_http_request_duration_seconds_count{route_group="/v1/plans",method="GET",status="200"} 1',
    );
    expect(text).toContain('# TYPE lares_sse_active_connections gauge');
    expect(text).toContain('lares_sse_active_connections 0');

    // Open an SSE stream and verify lares_sse_active_connections increments to 1, then drops back to 0 on abort.
    const ac = new AbortController();
    const sseRes = await fetch(`${baseUrl()}/v1/ui/events?cursor=0`, {
      headers: { 'x-user-ref': owner, accept: 'text/event-stream' },
      signal: ac.signal,
    });
    expect(sseRes.status).toBe(200);

    const duringText = await (await fetch(`${baseUrl()}/metrics`)).text();
    expect(duringText).toContain('lares_sse_active_connections 1');

    ac.abort();
    try {
      await sseRes.body?.cancel();
    } catch {
      // Expected when aborting an active SSE stream.
    }

    // Wait briefly for server-side cancel/abort propagation.
    let afterText = '';
    for (let i = 0; i < 20; i += 1) {
      afterText = await (await fetch(`${baseUrl()}/metrics`)).text();
      if (afterText.includes('lares_sse_active_connections 0')) break;
      await Bun.sleep(25);
    }
    expect(afterText).toContain('lares_sse_active_connections 0');
  });
});
