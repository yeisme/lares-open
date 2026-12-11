import { createHash } from 'node:crypto';
import { normalizeRoute } from '../observability/metrics.js';

export const HTTP_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5] as const;

const MAX_HISTOGRAM_SERIES = 500;

interface HistogramSeries {
  readonly routeGroup: string;
  readonly method: string;
  readonly status: string;
  readonly bucketCounts: number[];
  count: number;
  sum: number;
}

/**
 * Collapses a request pathname into a low-cardinality Prometheus `route_group` label:
 * - `/v1/plans/pln_123/approve` -> `/v1/plans`
 * - `/api/v1/action-intents/int_1/approve` -> `/api/v1/action-intents`
 * - `/healthz`, `/readyz`, `/metrics` -> exact pathname
 */
export function deriveRouteGroup(pathname: string): string {
  const normalized = normalizeRoute(pathname);
  if (normalized === '/' || normalized === '/healthz' || normalized === '/readyz' || normalized === '/metrics') {
    return normalized;
  }
  const parts = normalized.split('/').filter(Boolean);
  if (parts[0] === 'api' && parts[1] === 'v1' && parts[2]) {
    return `/api/v1/${parts[2]}`;
  }
  if (parts[0] === 'v1' && parts[1]) {
    return `/v1/${parts[1]}`;
  }
  return `/${parts.slice(0, 2).join('/')}`;
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export class HttpPerfMetrics {
  private readonly histograms = new Map<string, HistogramSeries>();
  private sseActive = 0;

  public observeHttpDuration(pathname: string, method: string, status: number, durationSeconds: number): void {
    const safeDuration = Number.isFinite(durationSeconds) && durationSeconds >= 0 ? durationSeconds : 0;
    const routeGroup = deriveRouteGroup(pathname);
    const upperMethod = method.toUpperCase();
    const statusStr = String(status);
    const key = `${routeGroup}|${upperMethod}|${statusStr}`;

    let series = this.histograms.get(key);
    if (!series) {
      if (this.histograms.size >= MAX_HISTOGRAM_SERIES) return;
      series = {
        routeGroup,
        method: upperMethod,
        status: statusStr,
        bucketCounts: new Array<number>(HTTP_DURATION_BUCKETS.length).fill(0),
        count: 0,
        sum: 0,
      };
      this.histograms.set(key, series);
    }

    series.count += 1;
    series.sum += safeDuration;
    for (let i = 0; i < HTTP_DURATION_BUCKETS.length; i += 1) {
      if (safeDuration <= HTTP_DURATION_BUCKETS[i]!) {
        series.bucketCounts[i] = (series.bucketCounts[i] ?? 0) + 1;
      }
    }
  }

  public incSseActive(): number {
    this.sseActive += 1;
    return this.sseActive;
  }

  public decSseActive(): number {
    this.sseActive = Math.max(0, this.sseActive - 1);
    return this.sseActive;
  }

  public getSseActive(): number {
    return this.sseActive;
  }

  public reset(): void {
    this.histograms.clear();
    this.sseActive = 0;
  }

  public toPrometheus(): string {
    const lines: string[] = [];

    lines.push(
      '# HELP lares_http_request_duration_seconds HTTP request duration in seconds.',
      '# TYPE lares_http_request_duration_seconds histogram',
    );
    for (const series of this.histograms.values()) {
      const baseLabels = `route_group="${escapePromLabel(series.routeGroup)}",method="${escapePromLabel(series.method)}",status="${escapePromLabel(series.status)}"`;
      for (let i = 0; i < HTTP_DURATION_BUCKETS.length; i += 1) {
        lines.push(
          `lares_http_request_duration_seconds_bucket{${baseLabels},le="${HTTP_DURATION_BUCKETS[i]}"} ${series.bucketCounts[i]}`,
        );
      }
      lines.push(`lares_http_request_duration_seconds_bucket{${baseLabels},le="+Inf"} ${series.count}`);
      lines.push(`lares_http_request_duration_seconds_sum{${baseLabels}} ${Number(series.sum.toFixed(6))}`);
      lines.push(`lares_http_request_duration_seconds_count{${baseLabels}} ${series.count}`);
    }

    lines.push(
      '# HELP lares_sse_active_connections Current number of active SSE connections.',
      '# TYPE lares_sse_active_connections gauge',
      `lares_sse_active_connections ${this.sseActive}`,
    );

    return `${lines.join('\n')}\n`;
  }
}

export const httpPerfMetrics = new HttpPerfMetrics();

/** Computes a lightweight weak ETag (`W/"<16-char sha256>"`) for a response payload. */
export function computeWeakEtag(payload: string | Uint8Array): string {
  const hash = createHash('sha256').update(payload).digest('hex').slice(0, 16);
  return `W/"${hash}"`;
}

function normalizeOpaqueTag(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith('W/') || trimmed.startsWith('w/') ? trimmed.slice(2).trim() : trimmed;
}

/** RFC 9110 weak ETag comparison for `If-None-Match`. */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const target = normalizeOpaqueTag(etag);
  return trimmed.split(',').some((candidate) => normalizeOpaqueTag(candidate) === target);
}

export const VOLATILE_TIMESTAMP_RE = /"(?:generated_at|probed_at|checked_at)":"[^"]*"/g;
const VOLATILE_FEELING_UPDATED_RE = /("schema":"lares\.persona_feeling\.v1"[^}]*)"updated_at":"[^"]*"/g;

export function normalizeVolatileForEtag(bodyText: string): string {
  return bodyText
    .replace(VOLATILE_TIMESTAMP_RE, '""')
    .replace(VOLATILE_FEELING_UPDATED_RE, '$1"updated_at":""');
}

/**
 * Adds a lightweight weak ETag (`W/"<hash>"`) to a read-only GET JSON response and
 * returns `304 Not Modified` when `If-None-Match` matches.
 * Volatile response-generation timestamps (`generated_at`, `probed_at`, `checked_at`)
 * are normalized out when hashing so semantically identical payloads hit 304.
 */
export async function withWeakEtag(request: Request, response: Response): Promise<Response> {
  if (request.method !== 'GET' || response.status !== 200) return response;
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) return response;

  const existingEtag = response.headers.get('etag');
  if (existingEtag) {
    if (etagMatches(request.headers.get('if-none-match'), existingEtag)) {
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      return new Response(null, { status: 304, headers });
    }
    return response;
  }

  const bodyText = await response.text();
  const etag = computeWeakEtag(normalizeVolatileForEtag(bodyText));
  const headers = new Headers(response.headers);
  headers.set('etag', etag);
  if (!headers.has('cache-control')) {
    headers.set('cache-control', 'private, max-age=0, must-revalidate');
  }
  const existingVary = headers.get('vary');
  if (!existingVary) {
    headers.set('vary', 'X-User-Ref');
  } else if (!existingVary.split(',').map((s) => s.trim().toLowerCase()).includes('x-user-ref')) {
    headers.set('vary', `${existingVary}, X-User-Ref`);
  }

  if (etagMatches(request.headers.get('if-none-match'), etag)) {
    headers.delete('content-length');
    return new Response(null, { status: 304, headers });
  }

  return new Response(bodyText, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
