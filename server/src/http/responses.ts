import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import type { ControlPlane, Run } from '../core.js';
import { computeDigest } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { normalizeRoute, systemMetrics } from '../observability/metrics.js';
import {
  computeWeakEtag,
  deriveRouteGroup,
  etagMatches,
  HTTP_DURATION_BUCKETS,
  httpPerfMetrics,
  normalizeVolatileForEtag,
  withWeakEtag,
} from './perf-metrics.js';

export {
  computeWeakEtag,
  deriveRouteGroup,
  etagMatches,
  HTTP_DURATION_BUCKETS,
  httpPerfMetrics,
  withWeakEtag,
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function resolveDefaultWebDistDir(): string {
  if (process.env.WEB_DIST_DIR) return process.env.WEB_DIST_DIR;
  const monorepoDist = resolve(import.meta.dir, '../../../apps/web/dist');
  if (existsSync(monorepoDist)) return monorepoDist;
  const packagedDist = resolve(import.meta.dir, '../../web-dist');
  return existsSync(packagedDist) ? packagedDist : monorepoDist;
}

export function tryServeStaticWeb(pathname: string, webDistDir: string): Response | null {
  if (!existsSync(webDistDir)) return null;
  const requested = pathname === '/' ? '/index.html' : pathname;
  const safeRel = normalize(requested).replace(/^(\.\.(\/|\\|$))+/, '');
  const candidate = join(webDistDir, safeRel);
  if (!candidate.startsWith(webDistDir)) return null;
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    const ext = extname(candidate).toLowerCase();
    return new Response(readFileSync(candidate), {
      status: 200,
      headers: {
        'content-type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      },
    });
  }
  return null;
}

export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, Accept, X-User-Ref, Idempotency-Key, If-Match, If-None-Match, X-Correlation-Id, Range, X-Artifact-Title, Authorization',
  // Server-Timing is unreadable cross-origin without this; the frontend needs it to
  // attribute slow requests to backend phases without a second round trip.
  'access-control-expose-headers': 'Server-Timing, ETag, X-Projection-Version, Retry-After, Location, X-Audit-Chain-Verified, X-Audit-Chain-Checked, X-Audit-Chain-Broken-At-Seq',
};

/**
 * Parses `LARES_CORS_ORIGINS` (comma-separated origin allowlist).
 * Returns `null` when unset/empty so existing dev/same-origin (`*`) behavior is preserved.
 */
export function parseCorsAllowlist(): string[] | null {
  const raw = process.env.LARES_CORS_ORIGINS?.trim();
  if (!raw) return null;
  const list = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

export function resolveCorsHeaders(request: Request): {
  headers: Record<string, string>;
  allowed: boolean;
  restricted: boolean;
} {
  const allowlist = parseCorsAllowlist();
  if (!allowlist) {
    return { headers: { ...CORS_HEADERS }, allowed: true, restricted: false };
  }
  const origin = request.headers.get('origin')?.trim() ?? '';
  const base: Record<string, string> = {
    'access-control-allow-methods': CORS_HEADERS['access-control-allow-methods']!,
    'access-control-allow-headers': CORS_HEADERS['access-control-allow-headers']!,
    'access-control-expose-headers': CORS_HEADERS['access-control-expose-headers']!,
    vary: 'Origin',
  };
  if (!origin) {
    return { headers: base, allowed: true, restricted: true };
  }
  if (allowlist.includes('*') || allowlist.includes(origin)) {
    return {
      headers: {
        ...base,
        'access-control-allow-origin': origin,
        'access-control-allow-credentials': 'true',
      },
      allowed: true,
      restricted: true,
    };
  }
  return { headers: base, allowed: false, restricted: true };
}

function applyCorsPolicy(request: Request, response: Response): Response {
  const policy = resolveCorsHeaders(request);
  if (!policy.restricted) return response;
  const headers = new Headers(response.headers);
  headers.delete('access-control-allow-origin');
  headers.delete('access-control-allow-credentials');
  for (const [k, v] of Object.entries(policy.headers)) {
    if (k === 'vary') {
      const existing = headers.get('vary');
      if (!existing) {
        headers.set('vary', v);
      } else if (!existing.split(',').map((s) => s.trim().toLowerCase()).includes('origin')) {
        headers.set('vary', `${existing}, Origin`);
      }
    } else {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function safePathname(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return '/';
  }
}

function trackSseResponse(request: Request, response: Response): Response {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/event-stream') || !response.body) {
    return response;
  }

  httpPerfMetrics.incSseActive();
  let closed = false;
  const reader = response.body.getReader();
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    httpPerfMetrics.decSseActive();
    request.signal?.removeEventListener('abort', onAbort);
  };
  const onAbort = () => {
    closeOnce();
    void reader.cancel().catch(() => {});
  };
  if (request.signal?.aborted) {
    onAbort();
  } else {
    request.signal?.addEventListener('abort', onAbort, { once: true });
  }

  const trackedStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          closeOnce();
          controller.close();
          return;
        }
        if (value) controller.enqueue(value);
      } catch (err) {
        closeOnce();
        controller.error(err);
      }
    },
    async cancel(reason) {
      closeOnce();
      try {
        await reader.cancel(reason);
      } catch {
        // Ignore downstream cancel errors on already-closed streams.
      }
    },
  });

  return new Response(trackedStream, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Wraps the API fetch handler with timing, metrics recording and a `Server-Timing`
 * response header. Only `/v1/*` and `/api/v1/*` paths are recorded so static asset
 * traffic cannot drown the route table.
 *
 * When `handle()` returns `undefined` (e.g. a successful `server.upgrade()` for
 * WebSockets), return `undefined` untouched as required by `Bun.serve`.
 */
export async function instrumentRequest(
  request: Request,
  handle: () => Promise<Response | undefined>,
): Promise<Response | undefined> {
  const started = performance.now();
  let response: Response | undefined;
  try {
    response = await handle();
  } catch (err) {
    const elapsed = performance.now() - started;
    const pathname = safePathname(request.url);
    systemMetrics.recordHttp({
      method: request.method,
      route: normalizeRoute(pathname),
      status: 500,
      durationMs: elapsed,
    });
    httpPerfMetrics.observeHttpDuration(pathname, request.method, 500, elapsed / 1000);
    throw err;
  }
  const elapsed = performance.now() - started;
  const pathname = safePathname(request.url);
  if (!response) {
    if (pathname.startsWith('/v1/') || pathname.startsWith('/api/v1/')) {
      systemMetrics.recordHttp({
        method: request.method,
        route: normalizeRoute(pathname),
        status: 101,
        durationMs: elapsed,
      });
      httpPerfMetrics.observeHttpDuration(pathname, request.method, 101, elapsed / 1000);
    }
    return undefined;
  }
  if (!pathname.startsWith('/v1/') && !pathname.startsWith('/api/v1/')) {
    if (pathname === '/healthz' || pathname === '/readyz') {
      httpPerfMetrics.observeHttpDuration(pathname, request.method, response.status, elapsed / 1000);
    }
    return applyCorsPolicy(request, response);
  }

  systemMetrics.recordHttp({
    method: request.method,
    route: normalizeRoute(pathname),
    status: response.status,
    durationMs: elapsed,
  });
  httpPerfMetrics.observeHttpDuration(pathname, request.method, response.status, elapsed / 1000);

  // A 304/204 has no body but still gets timing; only rebuild when we must add a header.
  const tracked = trackSseResponse(request, response);
  const corsAdjusted = applyCorsPolicy(request, tracked);
  const headers = new Headers(corsAdjusted.headers);
  headers.set('server-timing', `total;dur=${elapsed.toFixed(1)}`);
  return new Response(corsAdjusted.body, {
    status: corsAdjusted.status,
    statusText: corsAdjusted.statusText,
    headers,
  });
}

/**
 * Refreshes gauges that only the live control plane can observe. Called when the metrics
 * endpoint is read so the snapshot reflects current queue/stream state, not a stale tick.
 */
export function refreshRuntimeGauges(control: ControlPlane): void {
  const activeRuns = [...control.store.runs.values()].filter((run) =>
    ['accepted', 'running', 'waiting_approval'].includes(run.status),
  ).length;
  const pendingOutbox = [...control.store.outboxEffects.values()].filter(
    (effect) => effect.status === 'pending' || effect.status === 'executing',
  ).length;
  systemMetrics.setGauges({
    sseConnections: control.store.subscribers.size,
    queueDepth: activeRuns,
    outboxPending: pendingOutbox,
  });
}

export function projectionVersion(control: ControlPlane, owner: string, projection: string): string {
  // O(1) monotonic per-owner counter maintained by Store.emit / appendHydratedEvents.
  return `${projection}:v${control.store.ownerEventCount(owner)}`;
}

export function projectionEtag(projection: string, version: string): string {
  return `"${computeDigest(`${projection}:${version}`)}"`;
}

export function projectionResponse(
  request: Request,
  projection: string,
  version: string,
  data: Record<string, unknown>,
  status = 200,
): Response {
  const etag = projectionEtag(projection, version);
  const headers = {
    etag,
    'cache-control': 'private, max-age=0, must-revalidate',
    vary: 'X-User-Ref',
    'x-projection-version': version,
  };
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch === '*' || ifNoneMatch?.split(',').map((value) => value.trim()).includes(etag)) {
    return new Response(null, { status: 304, headers: { ...CORS_HEADERS, ...headers } });
  }
  return jsonWithCors({ projection_version: version, ...data }, { status, headers });
}

export function asyncAdmissionResponse(
  _request: Request,
  control: ControlPlane,
  _owner: string,
  result: { replayed: boolean; run?: Run; run_ref?: string } & Record<string, unknown>,
  compatibility: Record<string, unknown> = {},
  claimedStatus = 201,
): Response {
  const run = result.run ?? (result.run_ref ? control.store.runs.get(result.run_ref) : undefined);
  if (!run) throw new ControlPlaneApiError(500, 'projection_error', 'Async admission run projection is unavailable.');
  const admission = control.projectAsyncAdmission(run, run.receipt_ref ?? String(result.receipt_ref ?? ''));
  const queued = !result.replayed && admission.admission_status === 'queued';
  const headers: Record<string, string> = {
    location: admission.poll_url,
    'cache-control': 'private, max-age=0, must-revalidate',
    ...(queued ? { 'retry-after': String(Math.max(1, Math.ceil(admission.retry_after_ms / 1000))) } : {}),
  };
  return jsonWithCors({ ...result, ...admission, ...compatibility }, {
    status: result.replayed ? 200 : queued ? 202 : claimedStatus,
    headers,
  });
}

export function jsonWithCors(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, {
    ...init,
    headers: {
      ...CORS_HEADERS,
      ...(init.headers ?? {}),
    },
  });
}

export interface WeakEtagJsonOptions extends ResponseInit {
  /** Normalize volatile generation timestamps (`generated_at`, `probed_at`, `checked_at`) before hashing ETag. */
  stripVolatileTimestamps?: boolean;
  /** Compress response body with gzip when `Accept-Encoding` advertises `gzip`. */
  gzip?: boolean;
}

function acceptsGzip(request: Request): boolean {
  const raw = request.headers.get('accept-encoding');
  if (!raw) return false;
  if (!/\bgzip\b/i.test(raw)) return false;
  if (/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s|,|$)/i.test(raw)) return false;
  return true;
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('vary', token);
    return;
  }
  const items = existing.split(',').map((s) => s.trim().toLowerCase());
  if (!items.includes(token.toLowerCase())) {
    headers.set('vary', `${existing}, ${token}`);
  }
}

/**
 * Serializes `data` once, computes a lightweight weak ETag (`W/"<hash>"`),
 * returns `304 Not Modified` when `If-None-Match` matches, and optionally
 * gzips the response when `Accept-Encoding` includes `gzip`.
 */
export function jsonWithWeakEtag(request: Request, data: unknown, init: WeakEtagJsonOptions = {}): Response {
  const { stripVolatileTimestamps = false, gzip = false, ...responseInit } = init;
  const body = JSON.stringify(data);
  const hashInput = stripVolatileTimestamps ? normalizeVolatileForEtag(body) : body;
  const etag = computeWeakEtag(hashInput);
  const headers = new Headers(CORS_HEADERS);
  if (responseInit.headers) {
    new Headers(responseInit.headers).forEach((value, key) => headers.set(key, value));
  }
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('etag', etag);
  if (!headers.has('cache-control')) {
    headers.set('cache-control', 'private, max-age=0, must-revalidate');
  }
  appendVary(headers, 'X-User-Ref');
  if (gzip) {
    appendVary(headers, 'Accept-Encoding');
  }
  if (request.method === 'GET' && etagMatches(request.headers.get('if-none-match'), etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (gzip && acceptsGzip(request)) {
    const compressed = Bun.gzipSync(new TextEncoder().encode(body));
    headers.set('content-encoding', 'gzip');
    return new Response(compressed, {
      status: responseInit.status ?? 200,
      statusText: responseInit.statusText,
      headers,
    });
  }
  return new Response(body, {
    status: responseInit.status ?? 200,
    statusText: responseInit.statusText,
    headers,
  });
}

export function errorResponse(err: ControlPlaneApiError): Response {
  return jsonWithCors(
    {
      spec_version: 'personal-assistant.v0.1',
      error: {
        code: err.code,
        message: err.message,
        retryable: err.retryable,
        recovery: err.recovery,
        correlation_id: err.correlation_id,
        ...(err.details ? { details: err.details } : {}),
      },
    },
    { status: err.status },
  );
}
