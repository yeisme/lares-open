/**
 * In-process runtime metrics for the personal-assistant control plane.
 *
 * Design constraints:
 * - Zero external dependencies and no time-series database. Everything lives in
 *   bounded ring buffers so a long-running process cannot grow memory without limit.
 * - Cardinality safety: HTTP timings are keyed by a normalized route template, never
 *   by a raw path, so per-entity refs cannot explode the route map.
 * - Privacy: only numeric values, durations, status codes, method names and route
 *   templates are retained. Request bodies, prompts, credentials, ids and headers are
 *   never recorded.
 */

export const METRICS_WINDOW_MS = 15 * 60_000;
export const METRICS_CAPACITY = 2000;
export const HTTP_SLOW_MS = 300;
export const DB_SLOW_MS = 100;

export type LaresPhase = 'prompt' | 'rewrite' | 'delivery';

interface Sample {
  readonly at: number;
  readonly value: number;
}

/**
 * Fixed-capacity chronological ring buffer. Old entries are dropped from the head so
 * the structure never exceeds `capacity` samples regardless of traffic volume.
 */
class RingBuffer {
  private buf: Sample[] = [];

  public constructor(private readonly capacity: number = METRICS_CAPACITY) {}

  public push(value: number, at: number = Date.now()): void {
    if (!Number.isFinite(value)) return;
    this.buf.push({ at, value });
    if (this.buf.length > this.capacity) this.buf.splice(0, this.buf.length - this.capacity);
  }

  /** Values still inside the retention window, oldest first. */
  public values(now: number = Date.now()): number[] {
    const cutoff = now - METRICS_WINDOW_MS;
    const out: number[] = [];
    for (const s of this.buf) if (s.at >= cutoff) out.push(s.value);
    return out;
  }

  public count(now: number = Date.now()): number {
    return this.values(now).length;
  }

  public clear(): void {
    this.buf = [];
  }
}

/** Linear-interpolation quantile. Empty input returns null so callers render "—", never 0. */
export function quantile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

const round = (v: number | null, digits = 1): number | null =>
  v === null ? null : Math.round(v * 10 ** digits) / 10 ** digits;

const REF_SEGMENT = /^(bot|run|goal|gol|evt|apr|res|art|use|team|chat|tmb|mem|tpl|bp|pack|node|thr|tsk|que|prj)_[A-Za-z0-9_-]+$/;
const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX_SEGMENT = /^[0-9a-f]{16,}$/i;
const INT_SEGMENT = /^\d+$/;

/**
 * Collapse high-cardinality path segments into typed placeholders so a route map key
 * stays bounded: `/v1/bots/bot_ab12/dossier` -> `/v1/bots/:ref/dossier`.
 */
export function normalizeRoute(pathname: string): string {
  const segments = pathname.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return '/';
  const mapped = segments.map((seg) => {
    if (UUID_SEGMENT.test(seg)) return ':uuid';
    if (LONG_HEX_SEGMENT.test(seg)) return ':hex';
    if (INT_SEGMENT.test(seg)) return ':n';
    if (REF_SEGMENT.test(seg)) return ':ref';
    return seg;
  });
  return `/${mapped.join('/')}`;
}

export interface RouteStat {
  readonly route: string;
  readonly count: number;
  readonly errors: number;
  readonly p50_ms: number | null;
  readonly p95_ms: number | null;
  readonly p99_ms: number | null;
  readonly max_ms: number | null;
}

export interface SlowRoute {
  readonly route: string;
  readonly count: number;
  readonly p95_ms: number | null;
}

export interface SlowRequestRecord {
  readonly method: string;
  readonly route: string;
  readonly status: number;
  readonly duration_ms: number;
  readonly at: string;
}

export interface SystemMetricsSnapshot {
  readonly schema: 'lares.system_metrics.v1';
  readonly generated_at: string;
  readonly uptime_sec: number;
  readonly window_ms: number;
  readonly process: {
    readonly rss_mb: number;
    readonly heap_used_mb: number;
    readonly heap_total_mb: number;
    readonly event_loop_lag_p95_ms: number | null;
    readonly event_loop_lag_max_ms: number | null;
  };
  readonly http: {
    readonly total_requests: number;
    readonly error_requests: number;
    readonly latency_p50_ms: number | null;
    readonly latency_p95_ms: number | null;
    readonly latency_p99_ms: number | null;
    readonly slow_routes: readonly SlowRoute[];
    readonly top_routes: readonly RouteStat[];
    readonly recent_slow: readonly SlowRequestRecord[];
  };
  readonly db: {
    readonly queries: number;
    readonly slow_queries: number;
    readonly latency_p50_ms: number | null;
    readonly latency_p95_ms: number | null;
  };
  readonly runtime: {
    readonly sse_connections: number;
    readonly sse_reconnects: number;
    readonly projection_cache_size: number;
    readonly projection_cache_hits: number;
    readonly projection_cache_misses: number;
    readonly projection_cache_evictions: number;
    readonly projection_cache_hit_rate: number | null;
    readonly queue_depth: number;
    readonly outbox_pending: number;
  };
  readonly lares: {
    readonly plans: number;
    readonly rewrites: number;
    readonly rewrite_rate: number | null;
    readonly prompt_p95_ms: number | null;
    readonly rewrite_p95_ms: number | null;
    readonly delivery_p95_ms: number | null;
    readonly plan_p95_ms: number | null;
  };
}

interface RouteBucket {
  count: number;
  errors: number;
  durations: RingBuffer;
}

const MAX_ROUTE_KEYS = 200;
const MAX_SLOW_RECORDS = 20;

export class SystemMetrics {
  private readonly startedAt = Date.now();
  private readonly httpAll = new RingBuffer();
  private readonly routes = new Map<string, RouteBucket>();
  private readonly dbAll = new RingBuffer();
  private readonly laresPhase: Record<LaresPhase, RingBuffer> = {
    prompt: new RingBuffer(),
    rewrite: new RingBuffer(),
    delivery: new RingBuffer(),
  };
  private readonly eventLoopLag = new RingBuffer();
  private readonly recentSlow: SlowRequestRecord[] = [];
  private httpTotal = 0;
  private httpErrors = 0;
  private dbQueries = 0;
  private dbSlow = 0;
  private laresPlans = 0;
  private laresRewrites = 0;
  private sseConnections = 0;
  private sseReconnects = 0;
  private queueDepth = 0;
  private outboxPending = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private cacheEvictions = 0;
  private cacheSize = 0;
  private lagTimer: ReturnType<typeof setInterval> | null = null;

  /** HTTP request completion. `route` must already be normalized. */
  public recordHttp(input: { method: string; route: string; status: number; durationMs: number; at?: number }): void {
    const at = input.at ?? Date.now();
    const duration = Math.max(0, input.durationMs);
    this.httpTotal += 1;
    this.httpAll.push(duration, at);
    const failed = input.status >= 400;
    if (failed) this.httpErrors += 1;

    let bucket = this.routes.get(input.route);
    if (!bucket) {
      if (this.routes.size >= MAX_ROUTE_KEYS) return;
      bucket = { count: 0, errors: 0, durations: new RingBuffer() };
      this.routes.set(input.route, bucket);
    }
    bucket.count += 1;
    if (failed) bucket.errors += 1;
    bucket.durations.push(duration, at);

    if (duration >= HTTP_SLOW_MS) {
      this.recentSlow.push({
        method: input.method,
        route: input.route,
        status: input.status,
        duration_ms: Math.round(duration),
        at: new Date(at).toISOString(),
      });
      if (this.recentSlow.length > MAX_SLOW_RECORDS) this.recentSlow.splice(0, this.recentSlow.length - MAX_SLOW_RECORDS);
    }
  }

  public recordDb(durationMs: number, at: number = Date.now()): void {
    const duration = Math.max(0, durationMs);
    this.dbQueries += 1;
    this.dbAll.push(duration, at);
    if (duration >= DB_SLOW_MS) this.dbSlow += 1;
  }

  public recordLares(phase: LaresPhase, durationMs: number, at: number = Date.now()): void {
    this.laresPhase[phase].push(Math.max(0, durationMs), at);
  }

  public recordLaresPlan(durationMs: number, rewrote: boolean, at: number = Date.now()): void {
    this.laresPlans += 1;
    if (rewrote) this.laresRewrites += 1;
    this.recordLares('prompt', durationMs, at);
  }

  public recordProjectionCache(stat: {
    size?: number;
    hits?: number;
    misses?: number;
    evictions?: number;
  }): void {
    if (typeof stat.size === 'number') this.cacheSize = stat.size;
    if (typeof stat.hits === 'number') this.cacheHits = stat.hits;
    if (typeof stat.misses === 'number') this.cacheMisses = stat.misses;
    if (typeof stat.evictions === 'number') this.cacheEvictions = stat.evictions;
  }

  public setGauges(gauges: { sseConnections?: number; sseReconnects?: number; queueDepth?: number; outboxPending?: number }): void {
    if (typeof gauges.sseConnections === 'number') this.sseConnections = gauges.sseConnections;
    if (typeof gauges.sseReconnects === 'number') this.sseReconnects = gauges.sseReconnects;
    if (typeof gauges.queueDepth === 'number') this.queueDepth = gauges.queueDepth;
    if (typeof gauges.outboxPending === 'number') this.outboxPending = gauges.outboxPending;
  }

  public recordEventLoopLag(ms: number, at: number = Date.now()): void {
    this.eventLoopLag.push(Math.max(0, ms), at);
  }

  /** Starts the 100ms event-loop drift sampler. Idempotent and unref'd. */
  public startEventLoopSampler(): void {
    if (this.lagTimer) return;
    if (typeof setInterval !== 'function') return;
    let expected = Date.now() + 100;
    this.lagTimer = setInterval(() => {
      const now = Date.now();
      this.recordEventLoopLag(Math.max(0, now - expected), now);
      expected = now + 100;
    }, 100);
    // SAFETY: Bun and Node return a Timeout that exposes unref(); the DOM lib type for
    // setInterval does not declare it, so the optional call is guarded at runtime.
    (this.lagTimer as unknown as { unref?: () => void }).unref?.();
  }

  public stopEventLoopSampler(): void {
    if (!this.lagTimer) return;
    clearInterval(this.lagTimer);
    this.lagTimer = null;
  }

  public reset(): void {
    this.httpAll.clear();
    this.routes.clear();
    this.dbAll.clear();
    this.eventLoopLag.clear();
    for (const ring of Object.values(this.laresPhase)) ring.clear();
    this.recentSlow.length = 0;
    this.httpTotal = 0;
    this.httpErrors = 0;
    this.dbQueries = 0;
    this.dbSlow = 0;
    this.laresPlans = 0;
    this.laresRewrites = 0;
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.cacheEvictions = 0;
  }

  public snapshot(now: number = Date.now()): SystemMetricsSnapshot {
    const httpValues = this.httpAll.values(now);
    const dbValues = this.dbAll.values(now);
    const lagValues = this.eventLoopLag.values(now);
    const mem = readMemory();
    const promptValues = this.laresPhase.prompt.values(now);
    const rewriteValues = this.laresPhase.rewrite.values(now);
    const deliveryValues = this.laresPhase.delivery.values(now);
    const cacheTotal = this.cacheHits + this.cacheMisses;

    const topRoutes: RouteStat[] = [...this.routes.entries()]
      .map(([route, bucket]) => {
        const values = bucket.durations.values(now);
        return {
          route,
          count: bucket.count,
          errors: bucket.errors,
          p50_ms: round(quantile(values, 0.5)),
          p95_ms: round(quantile(values, 0.95)),
          p99_ms: round(quantile(values, 0.99)),
          max_ms: values.length ? Math.round(Math.max(...values)) : null,
        };
      })
      .sort((a, b) => (b.p95_ms ?? 0) - (a.p95_ms ?? 0));

    const slowRoutes: SlowRoute[] = topRoutes
      .filter((r) => (r.p95_ms ?? 0) >= HTTP_SLOW_MS)
      .slice(0, 10)
      .map((r) => ({ route: r.route, count: r.count, p95_ms: r.p95_ms }));

    return {
      schema: 'lares.system_metrics.v1',
      generated_at: new Date(now).toISOString(),
      uptime_sec: Math.round((now - this.startedAt) / 1000),
      window_ms: METRICS_WINDOW_MS,
      process: {
        rss_mb: mem.rss,
        heap_used_mb: mem.heapUsed,
        heap_total_mb: mem.heapTotal,
        event_loop_lag_p95_ms: round(quantile(lagValues, 0.95)),
        event_loop_lag_max_ms: lagValues.length ? Math.round(Math.max(...lagValues)) : null,
      },
      http: {
        total_requests: this.httpTotal,
        error_requests: this.httpErrors,
        latency_p50_ms: round(quantile(httpValues, 0.5)),
        latency_p95_ms: round(quantile(httpValues, 0.95)),
        latency_p99_ms: round(quantile(httpValues, 0.99)),
        slow_routes: slowRoutes,
        top_routes: topRoutes.slice(0, 10),
        recent_slow: [...this.recentSlow].reverse().slice(0, 10),
      },
      db: {
        queries: this.dbQueries,
        slow_queries: this.dbSlow,
        latency_p50_ms: round(quantile(dbValues, 0.5)),
        latency_p95_ms: round(quantile(dbValues, 0.95)),
      },
      runtime: {
        sse_connections: this.sseConnections,
        sse_reconnects: this.sseReconnects,
        projection_cache_size: this.cacheSize,
        projection_cache_hits: this.cacheHits,
        projection_cache_misses: this.cacheMisses,
        projection_cache_evictions: this.cacheEvictions,
        projection_cache_hit_rate: cacheTotal > 0 ? round(this.cacheHits / cacheTotal, 3) : null,
        queue_depth: this.queueDepth,
        outbox_pending: this.outboxPending,
      },
      lares: {
        plans: this.laresPlans,
        rewrites: this.laresRewrites,
        rewrite_rate: this.laresPlans > 0 ? round(this.laresRewrites / this.laresPlans, 3) : null,
        prompt_p95_ms: round(quantile(promptValues, 0.95)),
        rewrite_p95_ms: round(quantile(rewriteValues, 0.95)),
        delivery_p95_ms: round(quantile(deliveryValues, 0.95)),
        plan_p95_ms: round(quantile(promptValues, 0.95)),
      },
    };
  }

  /** Prometheus text exposition (version 0.0.4). Label values stay low-cardinality. */
  public toPrometheus(now: number = Date.now()): string {
    const snap = this.snapshot(now);
    const lines: string[] = [];
    const metric = (name: string, type: 'gauge' | 'counter', help: string, samples: string[]) => {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples);
    };
    const scalar = (name: string, type: 'gauge' | 'counter', help: string, value: number | null) => {
      if (value === null) return;
      metric(name, type, help, [`${name} ${value}`]);
    };

    scalar('lares_uptime_seconds', 'gauge', 'Process uptime in seconds.', snap.uptime_sec);
    scalar('lares_memory_rss_mb', 'gauge', 'Resident set size in MB.', snap.process.rss_mb);
    scalar('lares_memory_heap_used_mb', 'gauge', 'V8 heap used in MB.', snap.process.heap_used_mb);
    scalar('lares_event_loop_lag_p95_ms', 'gauge', 'Event loop lag p95 in ms.', snap.process.event_loop_lag_p95_ms);
    scalar('lares_http_requests_total', 'counter', 'Completed HTTP requests.', snap.http.total_requests);
    scalar('lares_http_errors_total', 'counter', 'HTTP responses with status >= 400.', snap.http.error_requests);
    scalar('lares_http_latency_p50_ms', 'gauge', 'HTTP latency p50 in ms.', snap.http.latency_p50_ms);
    scalar('lares_http_latency_p95_ms', 'gauge', 'HTTP latency p95 in ms.', snap.http.latency_p95_ms);
    scalar('lares_http_latency_p99_ms', 'gauge', 'HTTP latency p99 in ms.', snap.http.latency_p99_ms);
    scalar('lares_db_queries_total', 'counter', 'Timed database operations.', snap.db.queries);
    scalar('lares_db_slow_queries_total', 'counter', `Database operations slower than ${DB_SLOW_MS}ms.`, snap.db.slow_queries);
    scalar('lares_db_latency_p95_ms', 'gauge', 'Database latency p95 in ms.', snap.db.latency_p95_ms);
    scalar('lares_sse_connections', 'gauge', 'Active server-sent event connections.', snap.runtime.sse_connections);
    scalar('lares_sse_reconnects_total', 'counter', 'Observed SSE reconnects.', snap.runtime.sse_reconnects);
    scalar('lares_projection_cache_size', 'gauge', 'Entries held by the projection cache.', snap.runtime.projection_cache_size);
    scalar('lares_projection_cache_hit_rate', 'gauge', 'Projection cache hit rate in [0,1].', snap.runtime.projection_cache_hit_rate);
    scalar('lares_queue_depth', 'gauge', 'Queued runtime work items.', snap.runtime.queue_depth);
    scalar('lares_outbox_pending', 'gauge', 'Pending outbox deliveries.', snap.runtime.outbox_pending);
    scalar('lares_lares_plans_total', 'counter', 'Lares persona replies planned.', snap.lares.plans);
    scalar('lares_lares_rewrite_rate', 'gauge', 'Fraction of Lares replies that needed a rewrite.', snap.lares.rewrite_rate);
    scalar('lares_lares_plan_p95_ms', 'gauge', 'Lares reply planning p95 in ms.', snap.lares.plan_p95_ms);

    if (snap.http.top_routes.length > 0) {
      metric(
        'lares_http_route_latency_p95_ms',
        'gauge',
        'HTTP latency p95 per normalized route in ms.',
        snap.http.top_routes
          .filter((r) => r.p95_ms !== null)
          .map((r) => `lares_http_route_latency_p95_ms{route="${escapeLabel(r.route)}"} ${r.p95_ms}`),
      );
      metric(
        'lares_http_route_requests_total',
        'counter',
        'Requests per normalized route.',
        snap.http.top_routes.map((r) => `lares_http_route_requests_total{route="${escapeLabel(r.route)}"} ${r.count}`),
      );
    }

    return `${lines.join('\n')}\n`;
  }
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function readMemory(): { rss: number; heapUsed: number; heapTotal: number } {
  const usage = typeof process !== 'undefined' && typeof process.memoryUsage === 'function' ? process.memoryUsage() : null;
  const toMb = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;
  if (!usage) return { rss: 0, heapUsed: 0, heapTotal: 0 };
  return { rss: toMb(usage.rss), heapUsed: toMb(usage.heapUsed), heapTotal: toMb(usage.heapTotal) };
}

/** Process-wide metrics registry. */
export const systemMetrics = new SystemMetrics();

/**
 * Wraps a repository instance so every method call records database latency.
 *
 * Class-based repositories expose plain async CRUD methods (no fluent chaining), so a
 * property proxy is sufficient and does not require touching individual call sites.
 */
export function instrumentDbRepository<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop, recv) {
      const value = Reflect.get(obj, prop, recv);
      if (typeof value !== 'function') return value;
      const bound = (value as (...args: unknown[]) => unknown).bind(obj);
      return (...args: unknown[]) => {
        const start = performance.now();
        let out: unknown;
        try {
          out = bound(...args);
        } catch (err) {
          systemMetrics.recordDb(performance.now() - start);
          throw err;
        }
        if (out && typeof (out as Promise<unknown>).then === 'function') {
          return (out as Promise<unknown>).then(
            (result) => {
              systemMetrics.recordDb(performance.now() - start);
              return result;
            },
            (err) => {
              systemMetrics.recordDb(performance.now() - start);
              throw err;
            },
          );
        }
        systemMetrics.recordDb(performance.now() - start);
        return out;
      };
    },
  });
}
